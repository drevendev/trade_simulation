import contextlib
import io
import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import npm_audit_report as audit


class AuditIntegrityTests(unittest.TestCase):
    def run_report(self, report, dev=False):
        with tempfile.TemporaryDirectory() as folder:
            root = pathlib.Path(folder)
            report_file, lock_file = root / 'audit.json', root / 'package-lock.json'
            report_file.write_text(json.dumps(report), encoding='utf-8')
            lock_file.write_text(json.dumps({'packages': {'node_modules/pkg': {'dev': dev}}}), encoding='utf-8')
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = audit.main(['--report-json', str(report_file), '--lockfile', str(lock_file)])
            return code, out.getvalue(), err.getvalue()

    def report(self, severity='high'):
        return {'vulnerabilities': {'pkg': {'severity': severity, 'nodes': ['node_modules/pkg']}},
                'metadata': {'vulnerabilities': {'high': 1, 'total': 1}}}

    def test_bad_severity_fails_closed(self):
        for severity in (None, '', 'HIGH', 'unknown', [], 3):
            with self.subTest(severity=severity):
                code, out, err = self.run_report(self.report(severity))
                self.assertEqual(code, 2)
                self.assertNotIn('affected package', out)
                self.assertIn('invalid severity', err)
        report = self.report()
        del report['vulnerabilities']['pkg']['severity']
        self.assertEqual(self.run_report(report)[0], 2)

    def test_contradictory_summary_fails_closed(self):
        for report in (self.report('moderate'), {'vulnerabilities': {}, 'metadata': {'vulnerabilities': {'high': 1}}}):
            with self.subTest(report=report):
                self.assertEqual(self.run_report(report)[0], 2)
        for count in (True, '1', -1, 2):
            report = self.report()
            report['metadata']['vulnerabilities']['total'] = count
            self.assertEqual(self.run_report(report, dev=True)[0], 2)

    def test_valid_controls(self):
        self.assertEqual(self.run_report(self.report())[0], 3)
        code, out, _ = self.run_report(self.report(), dev=True)
        self.assertEqual(code, 0)
        self.assertIn('HIGH pkg [dev-only]', out)
        self.assertEqual(self.run_report({'vulnerabilities': {}, 'metadata': {'vulnerabilities': {'high': 0, 'total': 0}}})[0], 0)


    def test_direct_advisory_severity_fails_closed(self):
        for advisory_severity in ('high', 'critical', 'unknown', None, [], 3):
            with self.subTest(advisory_severity=advisory_severity):
                report = self.report('low')
                report['metadata']['vulnerabilities'] = {'low': 1, 'high': 0, 'total': 1}
                report['vulnerabilities']['pkg']['via'] = [
                    {'source': 1, 'severity': advisory_severity}
                ]
                code, out, err = self.run_report(report)
                self.assertEqual(code, 2)
                self.assertNotIn('affected package', out)
                self.assertIn('advisory', err)

    def test_valid_mixed_advisories_and_metavulnerability(self):
        report = self.report()
        report['vulnerabilities']['pkg']['via'] = [
            {'source': 1, 'severity': 'low'},
            {'source': 2, 'severity': 'high'},
            {'source': 3},
            'upstream',
        ]
        self.assertEqual(self.run_report(report)[0], 3)
        code, out, _ = self.run_report(report, dev=True)
        self.assertEqual(code, 0)
        self.assertIn('1 affected package(s)', out)
        self.assertIn('high=1', out)
        self.assertIn('via:upstream', out)
        report = self.report('low')
        report['metadata']['vulnerabilities'] = {'low': 1, 'total': 1}
        report['vulnerabilities']['pkg']['via'] = [{'source': 1, 'severity': 'low'}]
        self.assertEqual(self.run_report(report)[0], 0)


if __name__ == '__main__':
    unittest.main()
