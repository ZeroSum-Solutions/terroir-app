"""Pure source policy checks; these do not prove any browser behavior."""
from pathlib import Path
import re
import unittest
ROOT = Path(__file__).resolve().parents[2]
E2E = ROOT / 'e2e/next-ten'


class SourcePolicy(unittest.TestCase):
    def test_each_criterion_has_real_expect_workflow_and_complete_matrix(self):
        for n in range(1, 11):
            source = (E2E / f'C{n}.spec.ts').read_text()
            self.assertIn('for (const matrix of MATRIX) test(', source)
            self.assertIn('${TAGS}', source)
            self.assertIn('expect(', source)
            self.assertIn('await c.read()', source)
            self.assertIn(f'runCase(page, info, "C{n}"', source)
        contract = (E2E / 'contract.ts').read_text()
        for tag in ('keyboard', 'reduced-motion', 'overflow', 'hit-target', 'focus', 'recovery', 'long-identities', 'ledger'):
            self.assertIn('@' + tag, contract)

    def test_no_fake_payload_response_sleep_skip_or_service_start(self):
        source = '\n'.join(p.read_text() for p in E2E.glob('*.ts'))
        for pattern in (r'route\.fulfill\(', r'waitForTimeout\(', r'test\.(skip|fixme)\(', r'webServer\s*:'):
            self.assertIsNone(re.search(pattern, source), pattern)
        harness = (E2E / 'harness.ts').read_text()
        self.assertIn('await route.fetch(', harness)
        self.assertIn('await response.body()', harness)
        self.assertIn('await route.abort("connectionreset")', harness)
        self.assertIn('constants.O_EXCL | constants.O_NOFOLLOW, 0o600', harness)
        self.assertIn('trace: "off"', (E2E / 'playwright.config.ts').read_text())

    def test_driver_invocation_has_no_fixture_secrets_or_registry_commands(self):
        harness = (E2E / 'harness.ts').read_text()
        argv = (E2E / 'driver-invocation.ts').read_text()
        self.assertNotIn('bound.user', argv)
        self.assertNotIn('process.env', argv)
        self.assertIn('"--manifest", MANIFEST', argv)
        self.assertIn('Owned browser driver refused', argv)
        self.assertIn('invokeDriver as driver', harness)
        self.assertIn('credentials withheld', harness)

    def test_keyboard_traversal_preview_and_intermediate_checks_are_mandatory(self):
        workflows = '\n'.join(p.read_text() for p in E2E.glob('C*.spec.ts'))
        for pattern in (r'\.focus\(', r'\.fill\(', r'\.check\(', r'\.selectOption\(', r'\.press\('):
            self.assertIsNone(re.search(pattern, workflows), pattern)
        keyboard = (E2E / 'keyboard.ts').read_text()
        self.assertIn('keyboard.press("Tab")', keyboard)
        self.assertIn('document.activeElement === e', keyboard)
        harness = (E2E / 'harness.ts').read_text()
        self.assertIn('await c.attestPreview();', harness)
        self.assertIn('url.pathname === "/api/pilot/session"', harness)
        self.assertNotIn('NODE_ENV:', harness)
        for stage in ('uncertain', 'recovery', 'final'):
            self.assertIn('checkpoint("' + stage + '"', harness)
        self.assertIn('getClientRects()', (E2E / 'visual.ts').read_text())
        self.assertIn('style.transitionDuration', (E2E / 'visual.ts').read_text())

    def test_large_history_mapping_and_exact_import_regressions_remain(self):
        history = (E2E / 'C3.spec.ts').read_text()
        self.assertEqual(history.count('while (await history.getByRole'), 2)
        self.assertIn('const exactOriginal', history)
        mappings = (E2E / 'C5.spec.ts').read_text()
        self.assertIn('toBeGreaterThan(20)', mappings)
        self.assertIn('Next v2 rows', mappings)
        self.assertIn('reviewedImportMatches', (E2E / 'C4.spec.ts').read_text())


    def test_explicit_v2_config_and_precredential_registry_gate(self):
        config=(E2E/'playwright.v2.config.ts').read_text()
        self.assertIn('metadata: { nextTenDriverVersion: 2 }',config)
        self.assertIn('workers: 1, retries: 0',config)
        self.assertNotIn('process.env',config)
        driver=(ROOT/'scripts/acceptance/next-ten/browser-driver.py').read_text()
        branch=driver[driver.index('def execute_v2('):driver.index('def main(')]
        self.assertLess(branch.index('schema.entry_scope('),branch.index('fixture=f.Fixture('))
        self.assertLess(branch.index('producer.verify_registry('),branch.index('fixture=f.Fixture('))
        self.assertLess(branch.index('preview_identity('),branch.index('fixture.read_state('))
        self.assertIn("scope.capture_ready(phase='after')",branch)
        self.assertIn('challenge=entry_challenge',branch)
        self.assertIn('evidence.browser_entry(',branch)
        self.assertNotIn("p.lease('preview')",branch)
        self.assertNotIn('return execute(',branch)
        self.assertIn('credential_free_projection(response,action)',branch)


if __name__ == '__main__': unittest.main(verbosity=2)
