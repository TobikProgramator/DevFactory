"""Fast unit tests for pure logic: validation, pricing, parsing, redaction, message conversion."""
import pytest

from app.agents import results
from app.agents.catalog import ROLES
from app.core.security import decrypt_secret, encrypt_secret, redact
from app.providers import pricing
from app.providers.anthropic_provider import AnthropicProvider
from app.providers.base import Usage
from app.providers.openai_provider import OpenAIProvider
from app.tools.base import REGISTRY, specs_for
from app.tools.shell import is_install_command
from app.tools.testing import parse_counts, parse_junit


def _t(key, deps=(), role="backend_engineer"):
    return {"key": key, "title": "A task title", "description": "x" * 50, "agent_role": role,
            "acceptance_criteria": ["works"], "complexity": "S", "depends_on": list(deps)}


def test_task_graph_accepts_dag_and_rejects_cycles_and_unknown_deps():
    assert results.check_task_graph([_t("A"), _t("B", ["A"]), _t("C", ["A", "B"])]) is None
    assert "cycle" in results.check_task_graph([_t("A", ["B"]), _t("B", ["A"])])
    assert "unknown" in results.check_task_graph([_t("A", ["Z"])])
    assert "unique" in results.check_task_graph([_t("A"), _t("A")])
    assert "already exist" in results.check_task_graph([_t("A")], existing_keys={"A"})


def test_plan_validation_rejects_non_builder_roles_and_short_descriptions():
    good = {"prd_assessment": "x" * 30, "architecture_assessment": "y" * 30, "tasks": [_t("T-1")]}
    assert results.PLAN.validate(good) is None
    assert results.PLAN.validate({**good, "tasks": [_t("T-1", role="project_manager")]}) is not None
    assert results.PLAN.validate({**good, "tasks": [{**_t("T-1"), "description": "short"}]}) is not None
    assert results.PLAN.validate({**good, "tasks": []}) is not None


def test_result_tools_enforce_conditional_fields():
    base = {"summary": "s" * 30, "verification": "ran the tests"}
    assert results.COMPLETE_TASK.validate({**base, "status": "done"}) is None
    assert "blocker" in results.COMPLETE_TASK.validate({**base, "status": "blocked"})
    rv = {"summary": "s" * 30, "checks_run": ["pytest"]}
    assert results.REVIEW.validate({**rv, "decision": "approve"}) is None
    assert results.REVIEW.validate({**rv, "decision": "request_changes"}) is not None
    assert results.DELIVERY.validate({"ready": "yes", "summary": "s" * 90, "run_instructions": "r" * 30,
                                      "known_issues": []}) is not None


@pytest.mark.parametrize("command,expected", [
    ("pip install -r requirements.txt", True), ("cd frontend && npm install", True),
    ("python -m pip install fastapi", True), ("npx create-vite@latest web", True),
    ("npm run build", False), ("npm test", False), ("pip install x; curl http://evil", False),
    ("npm ci | tee log", False), ("pip install $(cat x)", False), ("python script.py", False),
    ("cd a && ls", False), ("", False)])
def test_install_allowlist(command, expected):
    assert is_install_command(command) is expected


def test_role_permissions_are_least_privilege():
    for role in ("project_manager", "software_architect", "ui_ux_designer"):
        assert not ROLES[role].tools & {"write_file", "edit_file", "delete_file", "run_command", "git_commit"}
    lead = ROLES["tech_lead"].tools
    assert "run_tests" in lead and not lead & {"write_file", "edit_file", "delete_file", "git_commit"}
    assert not ROLES["security_engineer"].tools & {"write_file", "git_commit"}
    assert {"write_file", "run_command", "git_commit"} <= ROLES["backend_engineer"].tools
    assert all(t in REGISTRY for r in ROLES.values() for t in r.tools), "every permitted tool must exist"
    assert "write_file" not in {s.name for s in specs_for("project_manager")}


def test_pricing_known_unknown_and_overrides():
    usage = Usage(input_tokens=1_000_000, output_tokens=1_000_000, cache_read_tokens=1_000_000)
    assert pricing.estimate_cost("claude-opus-5-5", usage) == pytest.approx(4 + 20 + 0.20)
    assert pricing.estimate_cost("claude-opus-5-5-20270101", Usage(input_tokens=1_000_000)) == pytest.approx(4.0)
    assert pricing.estimate_cost("some-unknown-model", usage) is None, "unknown models must not get a made-up cost"
    pricing.set_overrides({"some-unknown-model": {"input": 1, "output": 2}})
    try:
        assert pricing.estimate_cost("some-unknown-model", usage) == pytest.approx(1 + 2 + 0.1)
    finally:
        pricing.set_overrides({})


def test_junit_and_summary_parsing():
    xml = ('<testsuites><testsuite><testcase classname="t.a" name="ok" time="0.01"/>'
           '<testcase classname="t.a" name="bad" time="0.02"><failure message="boom">trace</failure></testcase>'
           '<testcase classname="t.a" name="skip"><skipped/></testcase></testsuite></testsuites>')
    cases = parse_junit(xml)
    assert [c["outcome"] for c in cases] == ["passed", "failed", "skipped"]
    assert "boom" in cases[1]["message"]
    assert parse_junit("<not xml") is None
    assert parse_counts("==== 3 passed, 1 failed, 2 skipped in 0.5s ====") == {"total": 6, "failed": 1, "skipped": 2}
    assert parse_counts("no summary here")["total"] is None


def test_secrets_are_encrypted_and_redacted():
    token = encrypt_secret("sk-live-abcdef")
    assert "sk-live" not in token and decrypt_secret(token) == "sk-live-abcdef"
    assert decrypt_secret("garbage") is None
    red = redact({"api_key": "x", "nested": {"Authorization": "Bearer y", "ok": 1}, "list": [{"password": "p"}]})
    assert red == {"api_key": "[redacted]", "nested": {"Authorization": "[redacted]", "ok": 1},
                   "list": [{"password": "[redacted]"}]}


CONVERSATION = [
    {"role": "user", "content": "do it"},
    {"role": "assistant", "text": "ok", "tool_calls": [{"id": "c1", "name": "read_file", "input": {"path": "a"}}],
     "native": {}},
    {"role": "tool", "results": [{"tool_call_id": "c1", "name": "read_file", "content": "data", "is_error": False},
                                 {"tool_call_id": "c2", "name": "x", "content": "bad", "is_error": True}],
     "note": "two turns left"},
]


def test_anthropic_message_conversion_keeps_tool_results_in_one_user_turn():
    out = AnthropicProvider._messages(CONVERSATION)
    assert [m["role"] for m in out] == ["user", "assistant", "user"]
    assert out[1]["content"][1] == {"type": "tool_use", "id": "c1", "name": "read_file", "input": {"path": "a"}}
    blocks = out[2]["content"]
    assert [b["type"] for b in blocks] == ["tool_result", "tool_result", "text"]
    assert blocks[1]["is_error"] is True and "is_error" not in blocks[0]


def test_anthropic_replays_native_content_unchanged():
    native = [{"type": "thinking", "thinking": "", "signature": "sig"}, {"type": "text", "text": "hi"}]
    out = AnthropicProvider._messages([{"role": "assistant", "text": "hi", "tool_calls": [],
                                        "native": {"kind": "anthropic", "content": native}}])
    assert out[0]["content"] is native


def test_openai_message_conversion():
    out = OpenAIProvider._messages("sys", CONVERSATION)
    assert [m["role"] for m in out] == ["system", "user", "assistant", "tool", "tool", "user"]
    assert out[2]["tool_calls"][0]["function"] == {"name": "read_file", "arguments": '{"path": "a"}'}
    assert out[4]["content"].startswith("ERROR:")


def test_an_empty_base_url_in_the_environment_does_not_replace_the_real_endpoint(monkeypatch):
    """Compose passes unset variables as empty strings. The SDKs would use that empty value as the address."""
    monkeypatch.setenv("OPENAI_BASE_URL", "")
    monkeypatch.setenv("ANTHROPIC_BASE_URL", "")
    kwargs = dict(api_key="k", base_url=None, timeout=10.0, max_retries=0)
    assert str(OpenAIProvider("OpenAI", **kwargs)._sdk().base_url) == "https://api.openai.com/v1/"
    assert str(AnthropicProvider("Anthropic", **kwargs)._sdk().base_url).rstrip("/") == "https://api.anthropic.com"
    custom = OpenAIProvider("Proxy", **{**kwargs, "base_url": "https://proxy.example/v1"})
    assert str(custom._sdk().base_url) == "https://proxy.example/v1/"


def test_openai_responses_input_replays_native_output_and_rebuilds_foreign_turns():
    native = [{"type": "reasoning", "id": "rs_1", "encrypted_content": "enc"},
              {"type": "function_call", "id": "fc_1", "call_id": "c1", "name": "read_file", "arguments": "{}"}]
    out = OpenAIProvider._input([
        {"role": "user", "content": "do it"},
        {"role": "assistant", "text": "", "tool_calls": [{"id": "c1", "name": "read_file", "input": {}}],
         "native": {"kind": "openai_responses", "output": native}},
        {"role": "tool", "results": [{"tool_call_id": "c1", "name": "read_file", "content": "", "is_error": True}], "note": "one turn left"},
    ])
    assert out[1:3] == native  # reasoning stays paired with its function call
    assert out[3] == {"type": "function_call_output", "call_id": "c1", "output": "ERROR: (no output)"}
    assert out[4] == {"role": "user", "content": "one turn left"}
    foreign = OpenAIProvider._input(CONVERSATION)  # turns produced by another provider carry no native output
    assert {"type": "function_call", "call_id": "c1", "name": "read_file", "arguments": '{"path": "a"}'} in foreign
    assert not any(i.get("type") == "reasoning" for i in foreign)


async def test_openai_uses_the_responses_api_with_tools_and_drops_rejected_parameters():
    from types import SimpleNamespace as NS

    import httpx
    import openai

    from app.providers.base import LLMRequest, ToolSpec

    calls = []

    class Item(NS):
        def model_dump(self, **_):
            return {k: v for k, v in vars(self).items() if v is not None}

    class Responses:
        async def create(self, **kw):
            calls.append(kw)
            if "temperature" in kw:
                resp = httpx.Response(400, request=httpx.Request("POST", "https://api.openai.com/v1/responses"))
                raise openai.BadRequestError("Unsupported parameter: 'temperature'", response=resp, body=None)
            return NS(status="completed", model="gpt-6-luna", incomplete_details=None,
                      usage=NS(input_tokens=100, output_tokens=20, input_tokens_details=NS(cached_tokens=40)),
                      output=[Item(type="reasoning", id="rs_1", encrypted_content="enc"),
                              Item(type="function_call", id="fc_1", call_id="c9", name="read_file", arguments='{"path": "a"}')])

    provider = OpenAIProvider("OpenAI", api_key="k", base_url=None, timeout=10.0, max_retries=0)
    provider._client = NS(responses=Responses(), chat=None)  # chat=None: Chat Completions must not be touched
    req = LLMRequest(system="sys", messages=[{"role": "user", "content": "go"}], model="gpt-6-luna", temperature=0.2,
                     effort="max", tools=[ToolSpec("read_file", "Read a file", {"type": "object", "properties": {}})])
    resp = await provider._complete(req)
    assert len(calls) == 2 and "temperature" not in calls[1]  # rejected once, dropped, remembered
    sent = calls[1]
    assert sent["instructions"] == "sys" and sent["store"] is False and sent["reasoning"] == {"effort": "xhigh"}
    assert sent["tools"][0] == {"type": "function", "name": "read_file", "description": "Read a file",
                                "parameters": {"type": "object", "properties": {}}, "strict": False}
    assert resp.stop_reason == "tool_use" and resp.tool_calls[0].id == "c9" and resp.tool_calls[0].input == {"path": "a"}
    assert resp.usage.input_tokens == 60 and resp.usage.cache_read_tokens == 40 and resp.usage.output_tokens == 20
    assert resp.native["kind"] == "openai_responses" and resp.native["output"][0]["type"] == "reasoning"
    await provider._complete(req)
    assert "temperature" not in calls[2]


def test_reasoning_effort_scales_with_task_complexity_and_with_each_retry():
    from app.orchestrator.tasks import effort_for

    assert [effort_for(c) for c in ("S", "M", "L")] == ["low", "medium", "high"]
    assert effort_for("S", attempt=2) == "medium" and effort_for("S", attempt=3) == "high"
    assert effort_for("L", attempt=5) == "high"  # capped at a level every model accepts
    assert effort_for(None) == "medium" and effort_for("weird") == "medium"


def test_change_plan_needs_tasks_only_when_the_change_is_small():
    from app.agents.results import CHANGE_PLAN

    assert CHANGE_PLAN.validate({"size": "large", "reason": "Needs written requirements first."}) is None
    assert CHANGE_PLAN.validate({"size": "small", "reason": "One line in the stylesheet."}) is not None
    task = {"key": "T-001", "title": "Make the background red", "description": "Change the body background colour to red.",
            "agent_role": "frontend_engineer", "acceptance_criteria": ["The page background is red"], "complexity": "S"}
    assert CHANGE_PLAN.validate({"size": "small", "reason": "One line in the stylesheet.", "tasks": [task]}) is None


def test_a_round_involves_only_the_specialists_it_needs():
    from app.orchestrator.state import Round

    first = Round()
    assert all(first.needs(r) for r in ("project_manager", "software_architect", "ui_ux_designer", "security_engineer"))
    assert not first.sized, "a build started before sizing existed runs the whole process"
    small_build = Round(mode="quick", team=frozenset())  # a first build can be sized as small too
    assert small_build.quick and small_build.sized and not small_build.is_change and small_build.prefix == ""
    assert not any(small_build.needs(r) for r in ("project_manager", "software_architect", "security_engineer"))
    unsized = Round(number=2, request="x")  # asked for the full process explicitly
    assert unsized.needs("ui_ux_designer") and unsized.needs("security_engineer")
    quick = Round(number=2, request="x", mode="quick", team=frozenset())
    assert not any(quick.needs(r) for r in ("project_manager", "software_architect", "ui_ux_designer", "security_engineer"))
    partial = Round(number=2, request="x", mode="full", team=frozenset({"software_architect"}))
    assert partial.needs("software_architect") and not partial.needs("project_manager") and not partial.needs("security_engineer")


def test_an_engineers_instructions_are_proportionate_to_the_task():
    from types import SimpleNamespace as NS

    from app.orchestrator.tasks import review_brief, task_brief

    def task(complexity):
        return NS(key="C3-T-001", title="Make the background green", description="Change the body background.",
                  acceptance_criteria=["The background is green"], relevant_files=["style.css"], branch="task/x",
                  complexity=complexity, review_feedback=None, iterations=1, agent_role="frontend_engineer")

    small = task_brief(task("S"), [], [], {"style.css": "body { background: red; }"}, design_docs=False)
    assert "Your task: C3-T-001" in small and "small task" in small
    assert '<file path="style.css">\nbody { background: red; }\n</file>' in small and "do not need to read" in small
    for skipped in ("Do not read planning documents", "Do not commit", "only if the tests"):
        assert skipped in small
    assert "read_document" not in small  # no stale architecture to send a small task off to read

    medium = task_brief(task("M"), [], [], None, design_docs=False)
    assert "small task" not in medium and "several files in one turn" in medium and "read_document" not in medium
    large = task_brief(task("L"), [], [], None, design_docs=True)
    assert "the architecture (read_document)" in large and "thoroughly" in large and "<file" not in large

    retry = task("S")
    retry.review_feedback, retry.iterations = "The test does not assert the colour.", 2
    assert "This is attempt 2" in task_brief(retry, [], [], None) and "The test does not assert" in task_brief(retry, [], [], None)

    diff = {"stat": "style.css | 2 +-", "patch": "-red\n+green"}
    assert "small change and the diff above is all of it" in review_brief(task("S"), {"status": "done"}, diff)
    assert "small change" not in review_brief(task("L"), {"status": "done"}, diff)


def test_the_pages_manifest_entry_becomes_a_workflow():
    import yaml

    from app.orchestrator.qa import _ROOT_URL_RE
    from app.services import pages_workflow as pw

    assert pw.parse(None) == (None, None)
    for bad in ("dist", {"build": "", "dir": "dist"}, {"build": "npm run build", "dir": "../etc"},
                {"build": "a\nb", "dir": "dist"}, {"build": "x", "dir": "a b"}):
        pages, problem = pw.parse(bad)
        assert pages is None and problem, bad
    pages, problem = pw.parse({"build": "npm run build -- --base=./", "dir": "dist/"})
    assert problem is None and pages == {"build": ["npm run build -- --base=./"], "dir": "dist"}

    wf = yaml.safe_load(pw.render(pages, ["npm ci"]))
    steps = wf["jobs"]["build"]["steps"]
    run = [s["run"] for s in steps if "run" in s]
    assert run == ["npm ci\n", "npm run build -- --base=./\n"]
    assert steps[-1] == {"uses": "actions/upload-pages-artifact@v3", "with": {"path": "dist"}}
    assert wf["jobs"]["build"]["if"] == "github.ref_name == github.event.repository.default_branch"
    assert wf["permissions"] == {"contents": "read", "pages": "write", "id-token": "write"}
    assert wf["jobs"]["deploy"]["steps"][0]["uses"] == "actions/deploy-pages@v4"

    # The blank-page case: a dev-server index.html, or a build with root-relative asset URLs.
    assert _ROOT_URL_RE.search('<script type="module" src="/src/main.tsx"></script>')
    assert _ROOT_URL_RE.search('<link rel="stylesheet" href="/assets/index.css">')
    assert not _ROOT_URL_RE.search('<script src="./assets/index.js"></script><a href="https://x.dev">')
    assert not _ROOT_URL_RE.search('<script src="//cdn.example.com/x.js"></script>')


def test_a_chain_of_tasks_is_sent_back_once_to_be_merged_or_made_parallel():
    from app.orchestrator.planning import plan_shape, reshape_request, too_serial

    def t(key, deps=(), size="M"):
        return {"key": key, "complexity": size, "depends_on": list(deps)}

    chain = [t("T-001", size="S"), t("T-002", ["T-001"]), t("T-003", ["T-002"]), t("T-004", ["T-003"], "L")]
    shape = plan_shape(chain)
    assert (shape["critical"], shape["total"], shape["large"]) == (9, 9, ["T-004"]) and too_serial(shape)
    assert "Merge chained tasks into one task" in reshape_request(shape)
    # A small skeleton, then four features side by side: the chain is the skeleton plus one feature.
    fan = [t("T-001", size="S")] + [t(f"T-00{i}", ["T-001"]) for i in range(2, 6)]
    shape = plan_shape(fan)
    assert (shape["critical"], shape["total"], shape["speedup"]) == (3, 9, 3.0) and not too_serial(shape)
    # Small plans are left alone however they are shaped.
    assert not too_serial(plan_shape(chain[:3]))


def test_round_stats_measure_how_many_agents_worked_at_once():
    from app.api.work import parallel_stats

    assert parallel_stats([]) is None
    serial = parallel_stats([(0, 60), (60, 120), (120, 180)])
    assert serial == {"runs": 3, "wall_seconds": 180, "agent_seconds": 180, "avg_parallel": 1.0, "peak_parallel": 1}
    fan = parallel_stats([(0, 60), (60, 180), (60, 180), (60, 180)])
    assert fan["avg_parallel"] == 2.33 and fan["peak_parallel"] == 3


def test_a_network_failure_without_network_is_explained_not_blamed_on_the_sandbox():
    from types import SimpleNamespace

    from app.tools.shell import format_exec, no_network_hint

    installs, off = SimpleNamespace(network_policy="installs"), SimpleNamespace(network_policy="off")
    dns = "WARN GET https://registry.npmjs.org/next error (EAI_AGAIN). Will retry"
    hint = no_network_hint(dns, installs, egress=False)
    assert "install=true" in hint and "pnpm install" in hint
    assert no_network_hint(dns, installs, egress=True) == ""  # it had network: a real outage, say nothing
    assert no_network_hint("AssertionError: 1 != 2", installs, egress=False) == ""
    assert "no external network access" in no_network_hint("Could not resolve host: pypi.org", off, egress=False)
    out = format_exec({"exit_code": 1, "duration": 1.0, "stdout": dns, "stderr": "", "hint": hint})
    assert out.endswith(hint.strip())


def test_a_long_run_sheds_the_bulk_of_its_older_turns_but_keeps_the_brief_and_recent_work():
    from app.agents.runner import KEEP_RECENT, _elide_old_tool_output

    big = "x" * 5000
    messages = [{"role": "user", "content": "the task brief " + big}]
    for i in range(30):
        messages.append({"role": "assistant", "text": f"step {i}", "native": {"kind": "openai_responses", "output": [big]},
                         "tool_calls": [{"id": f"c{i}", "name": "write_file", "input": {"path": f"f{i}.ts", "content": big}}]})
        messages.append({"role": "tool", "results": [{"tool_call_id": f"c{i}", "name": "write_file", "content": big}]})
    _elide_old_tool_output(messages)
    old, recent = messages[1:-KEEP_RECENT], messages[-KEEP_RECENT:]
    assert messages[0]["content"].endswith(big)  # the brief is never touched
    first_call = old[0]["tool_calls"][0]["input"]
    assert "native" not in old[0] and first_call["path"] == "f0.ts" and "5,000 characters elided" in first_call["content"]
    assert "elided" in old[1]["results"][0]["content"]
    assert all(m.get("native") or m["role"] == "tool" for m in recent)  # the latest turns stay exactly as they were
    assert recent[-1]["results"][0]["content"] == big
    small = [{"role": "user", "content": "brief"}, {"role": "assistant", "text": "x", "native": {"a": 1}, "tool_calls": []}]
    _elide_old_tool_output(small)
    assert small[1]["native"] == {"a": 1}  # short histories are left alone
