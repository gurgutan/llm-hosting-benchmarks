# Repository Guidelines

## Project Structure

This repository compares agent workloads on three test stands built with NVIDIA RTX PRO 6000 or 6000D GPUs.

- `benchmarks/suite/` contains the Python runner, fixture generators, and graders. Its `prompts/` directory holds one Markdown file per task, and `dashboard.png` is the vision task input.
- `benchmarks/vui-test/` is the frozen VUI snapshot. The runner verifies filenames, executable bits, and contents against `benchmarks/suite/snapshot.sha256`. To try the review task, create a disposable copy with `python3 benchmarks/suite/run.py prepare review /tmp/vui-review`. Choose an unused path outside `benchmarks/`.
- Each stand under `configs/` has its own Ansible playbook, example inventory, and OpenCode configuration. Put shared deployment logic, Compose templates, and monitoring assets in `configs/_shared/roles/vllm_benchmark/`.
- `docs/benchmarks/` defines the workload scenarios. `docs/reports/` holds hardware analyses.

## Development Commands

Run the Python commands from the repository root with Python 3.12+.

- `python3 -m unittest discover -s benchmarks/tests` runs the offline regression tests.
- `ruff check benchmarks/suite benchmarks/tests` lints the runner and tests.
- From each affected stand directory, run `ansible-playbook --syntax-check -i inventory.example.yml site.yml` so Ansible loads its local role paths. Check all three stands after changing the shared role.

Preview the pilot’s 17 runs offline for one stand and context window.

```bash
python3 benchmarks/suite/pilot.py --stand 4x-pro6000d-84gb \
  --window 32768 --out runs/4d-32k --dry-run
```

For a live pilot, prepare the client tools, configure the stand, and open its SSH tunnel. Omit `--dry-run` and use a fresh output directory outside `benchmarks/`. [Client setup](benchmarks/README.md) · [Stand setup and credentials](configs/README.md)

## Coding Style and Testing

Indent Python with four spaces and Ansible YAML with two. Use `snake_case` for Python functions and fully qualified Ansible modules such as `ansible.builtin.template`. Match each task’s prompt stem to its key in `grading.py`, as in `review.md` and `review`.

Place `unittest` cases in `benchmarks/tests/test_<feature>.py`. For context changes, test both token windows (32,768 and 262,144), the 4,096-token generation reserve, and identical inputs on replay. For grader changes, check an accepted result and a rejected one.

## Commits and Pull Requests

The only commit so far is `initial`. Use Conventional Commits for new work, for example `test: cover context replay`. In a PR, name the affected stands or tasks, link the relevant issue or workload scenario, and list the checks run. For GPU measurements, include the hardware, model, and window. Agents commit, merge, or push only when explicitly requested.
