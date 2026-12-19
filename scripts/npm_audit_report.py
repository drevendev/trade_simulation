"""Print bounded npm-audit advisory evidence without disguising outstanding risk.

Exit 0 for a valid audit report with no HIGH/CRITICAL non-dev or unknown-scope findings.
Existing dev-only findings are reported but not risk-accepted or remediated here.
Exit 2 if audit evidence is unavailable; exit 3 if a HIGH/CRITICAL finding
cannot be proven dev-only from the lockfile.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


def _safe(value: object) -> str:
    """Keep registry-controlled values from producing multiline log commands."""
    return " ".join(str(value).split()).replace("|", "/")[:180]


def _lock_scope(nodes: object, packages: dict) -> str:
    if not isinstance(nodes, list) or not nodes:
        return "unknown"
    flags = []
    for node in nodes:
        entry = packages.get(node) if isinstance(node, str) else None
        flags.append(entry.get("dev") is True if isinstance(entry, dict) else None)
    if all(flag is True for flag in flags):
        return "dev-only"
    if any(flag is False for flag in flags):
        return "non-dev"
    return "unknown"


def summarize(report: dict, lockfile: dict) -> str:
    if not isinstance(report, dict) or report.get("error"):
        raise ValueError(f"npm audit error: {_safe(report.get('error') if isinstance(report, dict) else report)}")
    findings = report.get("vulnerabilities")
    packages = lockfile.get("packages") if isinstance(lockfile, dict) else None
    if not isinstance(findings, dict) or not isinstance(packages, dict):
        raise ValueError("npm audit or package-lock.json is missing the required object fields")
    metadata = report.get("metadata", {})
    if not isinstance(metadata, dict):
        raise ValueError("npm audit metadata is malformed")
    totals = metadata.get("vulnerabilities", {})
    if not isinstance(totals, dict):
        raise ValueError("npm audit vulnerability counts are malformed")
    severity_order = ("info", "low", "moderate", "high", "critical")
    actual = dict.fromkeys(severity_order, 0)
    lines = ["Scope describes lockfile dependency classification, NOT exploit reachability.",
             "This is diagnostic evidence: findings remain open until separately remediated."]
    for package, detail in sorted(findings.items()):
        if not isinstance(detail, dict):
            raise ValueError(f"npm audit entry for {_safe(package)} is malformed")
        severity = detail.get("severity")
        if not isinstance(severity, str) or severity not in actual:
            raise ValueError(f"npm audit entry for {_safe(package)} has invalid severity")
        actual[severity] += 1
        via = detail.get("via") or []
        if not isinstance(via, list):
            raise ValueError(f"npm audit entry for {_safe(package)} has malformed via")
        references = []
        for item in via:
            if isinstance(item, dict):
                if "severity" in item:
                    advisory_severity = item["severity"]
                    if not isinstance(advisory_severity, str) or advisory_severity not in actual:
                        raise ValueError(f"npm audit advisory for {_safe(package)} has invalid severity")
                    if severity_order.index(advisory_severity) > severity_order.index(severity):
                        raise ValueError(f"npm audit advisory severity exceeds package severity for {_safe(package)}")
                references.append(_safe(item.get("url") or item.get("source") or "advisory"))
            elif isinstance(item, str):
                references.append("via:" + _safe(item))
        fix = detail.get("fixAvailable")
        if isinstance(fix, dict):
            fix_text = f"{_safe(fix.get('name', package))}@{_safe(fix.get('version', '?'))} (major={bool(fix.get('isSemVerMajor'))})"
        else:
            fix_text = str(fix) if isinstance(fix, bool) else "unknown"
        lines.append(
            f"{_safe(detail.get('severity', 'unknown')).upper()} {_safe(package)} "
            f"[{_lock_scope(detail.get('nodes'), packages)}] "
            f"range={_safe(detail.get('range', '?'))}; fix={fix_text}; "
            f"references={', '.join(references[:8]) or 'none'}"
        )
    for key, expected in {**actual, "total": len(findings)}.items():
        if key in totals and (type(totals[key]) is not int or totals[key] != expected):
            raise ValueError(f"npm audit metadata count mismatch: {key}")
    counts = ", ".join(f"{key}={actual[key]}" for key in ("critical", "high", "moderate", "low", "info"))
    lines.insert(0, f"npm audit: {len(findings)} affected package(s); {counts}.")
    return "\n".join(lines)



def high_findings_not_proven_dev_only(report: dict, lockfile: dict) -> list[str]:
    """Gate newly exposed HIGH/CRITICAL dependencies; uncertainty fails closed.

    A dev flag is lockfile classification only, not proof a package is safe.
    Existing dev-only advisories remain visible in the diagnostic report.
    """
    findings = report["vulnerabilities"]
    packages = lockfile["packages"]
    return sorted(
        package for package, detail in findings.items()
        if detail.get("severity") in ("high", "critical")
        and _lock_scope(detail.get("nodes"), packages) != "dev-only"
    )


def run_audit(runner=subprocess.run) -> dict:
    result = runner(["npm", "audit", "--json"], capture_output=True, text=True,
                    timeout=90, check=False)
    if result.returncode not in (0, 1):
        raise ValueError(f"npm audit command failed with exit {result.returncode}: {_safe(result.stderr)}")
    try:
        report = json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise ValueError(f"npm audit returned invalid JSON (exit {result.returncode})") from error
    if not isinstance(report, dict) or report.get("error"):
        raise ValueError(f"npm audit API error: {_safe(report.get('error') if isinstance(report, dict) else report)}")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report-json", type=Path, help="read a captured audit report instead of invoking npm")
    parser.add_argument("--lockfile", type=Path, default=Path("package-lock.json"))
    args = parser.parse_args(argv)
    try:
        lock = json.loads(args.lockfile.read_text(encoding="utf-8"))
        report = (json.loads(args.report_json.read_text(encoding="utf-8"))
                  if args.report_json else run_audit())
        print(summarize(report, lock))
        blocked = high_findings_not_proven_dev_only(report, lock)
        if blocked:
            print("::error::HIGH/CRITICAL npm audit findings not proven dev-only: "
                  + ", ".join(_safe(name) for name in blocked[:20]), file=sys.stderr)
            return 3
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(f"::error::npm audit evidence unavailable: {_safe(error)}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
