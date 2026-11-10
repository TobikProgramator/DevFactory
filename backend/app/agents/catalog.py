"""The ten specialist roles and the tools each one is permitted to use.

Permissions are enforced server-side by ToolExecutor on every call; a model cannot
grant itself a tool by asking for it.
"""
from __future__ import annotations

from dataclasses import dataclass

READ = {"list_dir", "read_file", "search_files", "read_document"}
GIT_READ = {"git_status", "git_diff", "git_log"}
WRITE = {"write_file", "edit_file", "delete_file"}
EXEC = {"run_command", "run_tests", "start_server", "stop_server", "server_logs", "browser_check"}
BUILD = READ | GIT_READ | WRITE | EXEC | {"git_commit", "inspect_package", "ask_tech_lead"}


@dataclass(frozen=True)
class Role:
    role: str
    name: str
    description: str
    icon: str
    tools: frozenset[str]
    can_install: bool = False      # may request network egress for package installation
    builder: bool = False          # may be assigned implementation tasks


ROLES: dict[str, Role] = {r.role: r for r in [
    Role("project_manager", "Project Manager",
         "Interprets requirements, writes the PRD, user stories and acceptance criteria, maintains the roadmap.",
         "clipboard-list", frozenset(READ)),
    Role("software_architect", "Software Architect",
         "Designs architecture, component boundaries, API contracts and the data model; identifies technical risk.",
         "network", frozenset(READ)),
    Role("ui_ux_designer", "UI/UX Designer",
         "Designs user flows, the design system and actionable frontend implementation specifications.",
         "palette", frozenset(READ)),
    Role("frontend_engineer", "Frontend Engineer",
         "Implements the web client: components, routing, state, API integration and responsive layouts.",
         "monitor", frozenset(BUILD), can_install=True, builder=True),
    Role("backend_engineer", "Backend Engineer",
         "Implements services, REST endpoints, business logic, validation and error handling.",
         "server", frozenset(BUILD), can_install=True, builder=True),
    Role("database_engineer", "Database Engineer",
         "Designs relational schemas, migrations, indexes and data-integrity rules.",
         "database", frozenset(BUILD), can_install=True, builder=True),
    Role("qa_engineer", "QA Engineer",
         "Writes and runs unit, integration and browser tests; analyses failures and verifies acceptance criteria.",
         "flask-conical", frozenset(BUILD), can_install=True, builder=True),
    Role("security_engineer", "Security Engineer",
         "Reviews auth, configuration, dependencies, secrets and container isolation; produces security reports.",
         "shield", frozenset(READ | GIT_READ | {"run_command", "inspect_package"}), can_install=True),
    Role("devops_engineer", "DevOps Engineer",
         "Owns Docker configuration, environment variables, builds, the run manifest and infrastructure diagnosis.",
         "container", frozenset(BUILD), can_install=True, builder=True),
    Role("tech_lead", "Tech Lead",
         "Coordinates all agents: approves plans, decomposes work, reviews every change against real files and "
         "test results, approves integration and decides when the project ships.",
         "crown", frozenset(READ | GIT_READ | {"run_command", "run_tests", "start_server", "stop_server",
                                                "server_logs", "browser_check"})),
]}

BUILDER_ROLES = [r.role for r in ROLES.values() if r.builder]


def author_for(role: str) -> tuple[str, str]:
    r = ROLES.get(role)
    return (f"{r.name} (DevFactory)" if r else "DevFactory", f"{role}@agents.devfactory.local")
