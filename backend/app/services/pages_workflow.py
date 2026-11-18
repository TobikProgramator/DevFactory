"""The GitHub Actions workflow that publishes a project's static build to GitHub Pages.

GitHub Pages without a workflow only serves files exactly as they are in a branch. Most web apps DevFactory builds
need a build step first (Vite, Next.js export, a bundler), so serving the branch shows a blank page. When the run
manifest declares `pages`, the platform writes this workflow from it: GitHub builds the site on every push to the
repository's default branch and deploys the result. The workflow is generated, never written by an agent, so what
runs on GitHub is always this reviewed template plus the project's own commands.
"""
from __future__ import annotations

import json
import re

PATH = ".github/workflows/devfactory-pages.yml"

# A plain relative directory inside the repository: no leading slash, no "..", no YAML or shell metacharacters.
_DIR_RE = re.compile(r"^(?!.*\.\.)[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$")


def parse(raw: object) -> tuple[dict | None, str | None]:
    """Validate the manifest's `pages` entry: {"build": "<command>" | [...], "dir": "<output directory>"}."""
    if raw is None:
        return None, None
    if not isinstance(raw, dict):
        return None, '"pages" must be an object: {"build": "<command>", "dir": "<directory>"}.'
    build = raw.get("build")
    commands = [build] if isinstance(build, str) else build if isinstance(build, list) else []
    commands = [c.strip() for c in commands if isinstance(c, str) and c.strip()]
    if not commands or any("\n" in c for c in commands):
        return None, '"pages.build" must be one or more single-line commands that build the static site.'
    out = str(raw.get("dir") or "").strip().strip("/")
    if not _DIR_RE.fullmatch(out):
        return None, '"pages.dir" must be the relative directory the build writes the site to (for example "dist").'
    return {"build": commands, "dir": out}, None


def _run(commands: list[str]) -> str:
    return "\n".join(f"          {c}" for c in commands)


def render(pages: dict, setup: list[str]) -> str:
    """The workflow file for a validated `pages` entry and the manifest's setup commands."""
    install = _run(setup) if setup else "          echo 'No setup commands in devfactory.json'"
    return f"""\
# Written by DevFactory from the "pages" entry in devfactory.json. Edit the manifest, not this file:
# DevFactory rewrites it at the end of every round of work.
name: Deploy to GitHub Pages

on: [push, workflow_dispatch]

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: false

jobs:
  build:
    # Only the default branch is published. Work branches still run nothing here.
    if: github.ref_name == github.event.repository.default_branch
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - id: pages
        uses: actions/configure-pages@v5
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - name: Install
        run: |
{install}
      - name: Build the site
        env:
          # The path the site is served under, e.g. /my-repo. Builds should use relative asset URLs or this.
          PAGES_BASE_PATH: ${{{{ steps.pages.outputs.base_path }}}}
        run: |
{_run(pages["build"])}
      - uses: actions/upload-pages-artifact@v3
        with:
          path: {json.dumps(pages["dir"])}

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{{{ steps.deployment.outputs.page_url }}}}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
"""
