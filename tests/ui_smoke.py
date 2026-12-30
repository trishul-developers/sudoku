"""Dependency-light browser interaction & accessibility regression checks (Playwright is CI-only)."""
import os
import unittest
from playwright.sync_api import sync_playwright

URL = os.getenv('SUDOKU_UI_URL', 'http://127.0.0.1:4173')


class PureSudokuUiSmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._pw = sync_playwright().start()
        cls.browser = cls._pw.chromium.launch(
            headless=True,
            executable_path=os.getenv('SUDOKU_CHROMIUM_PATH') or None,
            args=['--no-sandbox'],
        )

    @classmethod
    def tearDownClass(cls):
        try:
            cls.browser.close()
        finally:
            cls._pw.stop()

    def _open_page(self, width, height):
        ctx = self.browser.new_context(
            viewport={'width': width, 'height': height},
            device_scale_factor=1,
            has_touch=True,
            is_mobile=width < 600,
            reduced_motion='reduce',
        )
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda err: errors.append(str(err)))
        page.goto(URL, wait_until='domcontentloaded')
        page.wait_for_selector('#sudoku-grid[data-ready="true"] .cell[data-idx="80"]')
        self.addCleanup(ctx.close)
        return page, errors

    def test_responsive_layouts_and_ergonomic_keypad(self):
        for width, height in [(360, 640), (360, 740), (412, 915), (768, 1024), (800, 420)]:
            with self.subTest(viewport=f'{width}x{height}'):
                page, errors = self._open_page(width, height)
                layout = page.evaluate('''() => ({
                  board: document.querySelector('.board-wrapper').getBoundingClientRect().width,
                  shell: document.getElementById('app-shell').getBoundingClientRect().width,
                  key: document.querySelector('.num-btn').getBoundingClientRect().width,
                  horizontalScroll: document.documentElement.scrollWidth - innerWidth
                })''')
                self.assertGreaterEqual(layout['board'], 220)
                if height > width:
                    self.assertGreaterEqual(layout['board'], layout['shell'] - 2)
                self.assertLessEqual(layout['horizontalScroll'], 1)

                pad = page.locator('.num-btn').evaluate_all(
                    'els => els.map(e => ({y: Math.round(e.getBoundingClientRect().top), w: Math.round(e.getBoundingClientRect().width)}))'
                )
                self.assertEqual(len(pad), 9)
                rows = len({k['y'] for k in pad})
                if width < 420:
                    # 5+4 ergonomic two-row numpad guarantees >= 48px touch width on phones
                    self.assertEqual(rows, 2)
                    self.assertGreaterEqual(layout['key'], 48)
                else:
                    self.assertEqual(rows, 1)
                    self.assertGreaterEqual(layout['key'], 36)
                self.assertLessEqual(max(k['w'] for k in pad) - min(k['w'] for k in pad), 2)
                self.assertEqual(errors, [])

    def test_aria_grid_hierarchy_roving_tabindex_and_spacebar_guard(self):
        page, errors = self._open_page(360, 740)
        self.assertEqual(page.locator('#sudoku-grid > [role="row"]').count(), 9)
        self.assertEqual(page.locator('#sudoku-grid [role="row"] > [role="gridcell"]').count(), 81)
        self.assertEqual(page.locator('#sudoku-grid [role="gridcell"][tabindex="0"]').count(), 1)

        page.locator('#btn-theme').focus()
        page.keyboard.press('Space')
        self.assertEqual(page.locator('#btn-notes').get_attribute('aria-pressed'), 'false')
        self.assertEqual(errors, [])

    def test_gameplay_undo_redo_notes_2step_hint_modals_and_back_lifecycle(self):
        page, errors = self._open_page(360, 740)

        square = page.locator('.cell:not(.given)').first
        idx = int(square.get_attribute('data-idx'))
        square.click()
        page.locator('.num-btn').first.click()
        placed = page.locator(f'.cell[data-idx="{idx}"] .cell-val').text_content()
        self.assertEqual(placed, '1')

        page.locator('#btn-undo').click()
        self.assertEqual(page.locator(f'.cell[data-idx="{idx}"] .cell-val').text_content(), '')
        page.keyboard.press('Control+y')
        self.assertEqual(page.locator(f'.cell[data-idx="{idx}"] .cell-val').text_content(), '1')

        page.locator('#btn-auto-notes').click()

        # 2-step coaching hint: 1st click previews without deducting, 2nd click applies
        page.locator('#btn-hint').click()
        self.assertEqual(page.locator('#hint-badge').inner_text(), '3')
        self.assertEqual(page.locator('#hint-label').inner_text(), 'Apply')
        page.locator('#btn-hint').click()
        self.assertEqual(page.locator('#hint-badge').inner_text(), '2')

        page.locator('[data-diff="medium"]').click()
        self.assertEqual(page.locator('#modal-confirm.open').count(), 1)
        page.locator('#btn-confirm-cancel').click()
        self.assertEqual(page.locator('.diff-chip.active').get_attribute('data-diff'), 'easy')

        page.locator('[data-diff="easy"]').click()
        self.assertEqual(page.locator('.modal-backdrop.open').count(), 0)

        page.locator('[data-diff="medium"]').click()
        page.locator('#btn-confirm-yes').click()
        page.wait_for_selector('#sudoku-grid[data-ready="true"]')
        self.assertEqual(page.locator('.diff-chip.active').get_attribute('data-diff'), 'medium')

        page.locator('#btn-settings').click()
        page.locator('#toggle-fast-mode').click()
        self.assertEqual(page.locator('#toggle-fast-mode').get_attribute('aria-checked'), 'true')
        page.locator('[data-close="modal-settings"]').first.click()
        self.assertEqual(page.locator('.num-btn[aria-pressed="true"]').count(), 0)
        page.locator('#btn-notes').click()
        self.assertEqual(page.locator('#btn-notes').get_attribute('aria-pressed'), 'true')

        page.locator('#btn-theme').click()
        self.assertEqual(page.locator('html').get_attribute('data-theme'), 'dark')

        page.locator('#btn-settings').click()
        page.locator('#toggle-check-mistakes').click()
        self.assertEqual(page.locator('#toggle-check-mistakes').get_attribute('aria-checked'), 'false')
        self.assertTrue(page.locator('#toggle-mistake-limit').is_disabled())
        page.locator('#toggle-haptics').click()
        self.assertEqual(page.locator('#toggle-haptics').get_attribute('aria-checked'), 'false')
        page.locator('[data-close="modal-settings"]').first.click()

        page.locator('#btn-stats').click()
        page.locator('#btn-reset-stats').click()
        self.assertEqual(page.locator('#modal-confirm.open').count(), 1)
        # Underlying stats modal must be inert while confirm modal is stacked on top
        self.assertTrue(page.evaluate('document.getElementById("modal-stats").inert === true'))
        page.locator('#btn-confirm-cancel').click()
        self.assertEqual(page.locator('#modal-stats.open').count(), 1)
        self.assertTrue(page.evaluate('document.getElementById("modal-stats").inert === false'))
        self.assertTrue(page.evaluate('window.PureSudokuBridge.handleBack()'))
        self.assertEqual(page.locator('.modal-backdrop.open').count(), 0)
        self.assertTrue(page.evaluate('window.PureSudokuBridge.handleBack()'))
        self.assertEqual(page.locator('#pause-overlay.active').count(), 1)
        self.assertFalse(page.evaluate('window.PureSudokuBridge.handleBack()'))

        page.reload(wait_until='domcontentloaded')
        page.wait_for_selector('#sudoku-grid[data-ready="true"] .cell[data-idx="80"]')
        self.assertEqual(page.locator('#pause-overlay.active').count(), 1)
        self.assertEqual(errors, [])


if __name__ == '__main__':
    unittest.main()
