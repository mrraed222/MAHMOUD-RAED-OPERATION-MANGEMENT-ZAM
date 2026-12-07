#!/usr/bin/env python3
"""Browser regression tests for manage-templates ordering; uses only local Chromium and in-memory fakes."""
from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML_PATH = ROOT / "manage-templates" / "index.html"
CHROMIUM = "/usr/bin/chromium"


def extract_logic() -> str:
    source = HTML_PATH.read_text(encoding="utf-8")
    # Include the production ordering helpers, interaction handlers, and filter logic verbatim.
    start = source.index("function templateOrderCards(scope)")
    end = source.index("async function loadTemplates()", start)
    filter_start = source.index("function applyTemplateFilters()")
    filter_end = source.index("// ===== إدارة الثلاجات =====", filter_start)
    return source[start:end] + "\n" + source[filter_start:filter_end]


DOM = r'''<!doctype html><meta charset="utf-8"><style>
body{font:16px sans-serif;margin:30px}.card{height:90px;border:1px solid #777;margin:8px;padding:8px}
.template-drag-handle{width:44px;height:44px;touch-action:none}.template-dragging{opacity:.5}.template-drop-target{outline:2px solid blue}
</style>
<input id="template-search"><select id="template-frequency-filter"><option value="all">all</option><option value="weekly">weekly</option></select>
<p id="template-reorder-status" aria-live="polite"></p><p id="template-search-count"></p><main id="templates-container"><section id="scope" data-order-scope>
<div class="card" data-template-card data-template-id="a" data-frequency="daily"><h4>Alpha</h4><button class="template-drag-handle">↕</button></div>
<div class="card" data-template-card data-template-id="b" data-frequency="daily"><h4>Bravo</h4><button class="template-drag-handle">↕</button></div>
<div class="card" data-template-card data-template-id="c" data-frequency="daily"><h4>Charlie</h4><button class="template-drag-handle">↕</button></div>
<div class="card" data-template-card data-template-id="d" data-frequency="weekly"><h4>Delta</h4></div>
</section></main>'''

BOOTSTRAP = r'''(() => {
window.activeTemplateGroupById = new Map([...document.querySelectorAll('[data-template-card]')].map(c => [c.dataset.templateId,{id:c.dataset.templateId,groupTemplateIds:[c.dataset.templateId]}]));
window.__saved=[]; window.ZamAPI={updateTemplateSortOrder: async groups=>{window.__saved.push(groups.map(g=>g.templateIds[0]));}};
window.loadTemplates=async()=>{document.querySelectorAll('.template-drag-handle').forEach(h=>h.disabled=false);}; window.alert=()=>{};
})();'''


class TemplateReorderBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.logic = extract_logic()
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(executable_path=CHROMIUM, headless=True, args=["--no-sandbox"])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()

    def setUp(self):
        self.context = self.browser.new_context(viewport={"width": 900, "height": 800}, has_touch=True)
        self.context.route("**/*", lambda route: route.abort())
        self.page = self.context.new_page()
        self.page.set_content(DOM)
        self.page.add_script_tag(content=BOOTSTRAP + "\n" + self.logic + "\ninstallTemplateReorderInteractions(document.getElementById('templates-container'));\napplyTemplateFilters();")

    def tearDown(self):
        self.context.close()

    def order(self):
        return self.page.locator("#scope > [data-template-card]").evaluate_all("els=>els.map(e=>e.dataset.templateId)")

    def wait_save(self, expected):
        self.page.wait_for_function("expected=>window.__saved.length>0 && JSON.stringify(window.__saved.at(-1))===JSON.stringify(expected)", arg=expected, timeout=5000)

    def assert_order(self, expected, context):
        actual = self.order()
        self.assertEqual(actual, expected, f"{context}: actual DOM order={actual}; saved={self.page.evaluate('window.__saved')}; status={self.page.locator('#template-reorder-status').inner_text()!r}")

    def test_mouse_drag_handle_and_drop_saves_order(self):
        a = self.page.locator('[data-template-id="a"] .template-drag-handle')
        b = self.page.locator('[data-template-id="b"]')
        a_box, b_box = a.bounding_box(), b.bounding_box()
        self.page.mouse.move(a_box["x"] + 15, a_box["y"] + 15)
        self.page.mouse.down()
        self.page.mouse.move(b_box["x"] + 100, b_box["y"] + b_box["height"] - 4, steps=8)
        self.page.mouse.up()
        self.wait_save(["b", "a", "c", "d"])
        self.assert_order(["b", "a", "c", "d"], "mouse drag/drop")

    def test_real_touch_drag_via_cdp(self):
        self.context.new_cdp_session(self.page).send("Emulation.setTouchEmulationEnabled", {"enabled": True, "maxTouchPoints": 1})
        cdp = self.context.new_cdp_session(self.page)
        a = self.page.locator('[data-template-id="c"] .template-drag-handle').bounding_box()
        b = self.page.locator('[data-template-id="a"]').bounding_box()
        sx, sy = a["x"] + 15, a["y"] + 15
        tx, ty = b["x"] + 120, b["y"] + 5
        cdp.send("Input.dispatchTouchEvent", {"type":"touchStart", "touchPoints":[{"x":sx,"y":sy,"id":1}]})
        for i in range(1, 9):
            cdp.send("Input.dispatchTouchEvent", {"type":"touchMove", "touchPoints":[{"x":sx+(tx-sx)*i/8,"y":sy+(ty-sy)*i/8,"id":1}]})
        cdp.send("Input.dispatchTouchEvent", {"type":"touchEnd", "touchPoints":[]})
        self.wait_save(["c", "a", "b", "d"])
        self.assert_order(["c", "a", "b", "d"], "CDP touch drag")

    def test_keyboard_multiple_moves_then_commit_preserves_focus(self):
        handle = self.page.locator('[data-template-id="c"] .template-drag-handle')
        handle.focus()
        handle.press("Space")
        handle.press("ArrowUp")
        handle.press("ArrowUp")
        self.assert_order(["c", "a", "b", "d"], "two keyboard arrow moves")
        handle.press("Enter")
        self.wait_save(["c", "a", "b", "d"])
        self.page.wait_for_function("document.activeElement?.closest('[data-template-card]')?.dataset.templateId === 'c'")
        self.assertTrue(self.page.locator('[data-template-id="c"] .template-drag-handle').evaluate("e=>e===document.activeElement"))

    def test_escape_restores_original_and_does_not_save(self):
        h = self.page.locator('[data-template-id="a"] .template-drag-handle')
        h.focus(); h.press("Space"); h.press("ArrowDown")
        self.assert_order(["b", "a", "c", "d"], "pre-Escape keyboard move")
        h.press("Escape")
        self.assert_order(["a", "b", "c", "d"], "Escape rollback")
        self.assertEqual(self.page.evaluate("window.__saved"), [])
        self.assertTrue(h.evaluate("e=>e===document.activeElement"))

    def test_failed_save_reloads_stored_order_and_alerts(self):
        self.page.evaluate("""() => {
          const scope = document.querySelector('#scope');
          const original = [...scope.children];
          window.alert = message => { window.__alert = message; };
          window.ZamAPI.updateTemplateSortOrder = async () => { throw new Error('simulated failure'); };
          window.loadTemplates = async () => { original.forEach(card => scope.appendChild(card)); };
        }""")
        h = self.page.locator('[data-template-id="a"] .template-drag-handle')
        h.focus(); h.press("Space"); h.press("ArrowDown"); h.press("Enter")
        self.page.wait_for_function("window.__alert && document.querySelector('#template-reorder-status').textContent.includes('تعذّر')")
        self.assert_order(["a", "b", "c", "d"], "failed-save reload")
        self.assertIn("تعذّر تأكيد حفظ الترتيب", self.page.evaluate("window.__alert"))
        self.assertEqual(self.page.evaluate("window.__saved"), [])

    def test_pointercancel_lost_capture_blur_restore_and_no_save(self):
        for kind in ("pointercancel", "lostpointercapture", "blur"):
            self.page.evaluate("""() => {
              const h = document.querySelector('[data-template-id=a] .template-drag-handle');
              const start = h.getBoundingClientRect();
              const target = document.querySelector('[data-template-id=b]').getBoundingClientRect();
              h.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true,isPrimary:true,button:0,pointerId:77,clientX:start.x+5,clientY:start.y+5}));
              window.dispatchEvent(new PointerEvent('pointermove', {bubbles:true,isPrimary:true,pointerId:77,clientX:target.x+100,clientY:target.bottom-5}));
            }""")
            self.assert_order(["b", "a", "c", "d"], f"pre-{kind} move")
            self.page.evaluate("""kind => {
              const h = document.querySelector('[data-template-id=a] .template-drag-handle');
              if (kind === 'blur') window.dispatchEvent(new Event('blur'));
              else (kind === 'lostpointercapture' ? h : window).dispatchEvent(new PointerEvent(kind, {bubbles:true,isPrimary:true,pointerId:77}));
            }""", kind)
            self.assertEqual(self.order(), ["a", "b", "c", "d"], f"failed to restore after {kind}")
            self.assertEqual(self.page.evaluate("window.__saved"), [], f"unexpected save after {kind}")

    def test_filter_cancels_keyboard_move_and_disables_handles(self):
        h=self.page.locator('[data-template-id="a"] .template-drag-handle')
        h.focus(); h.press("Space"); h.press("ArrowDown")
        self.page.locator("#template-search").fill("bravo")
        self.page.evaluate("applyTemplateFilters()")
        self.assert_order(["a", "b", "c", "d"], "filter cancellation rollback")
        self.assertEqual(self.page.evaluate("window.__saved"), [])
        self.assertTrue(self.page.locator('.template-drag-handle').first.is_disabled())

    def test_boundary_and_non_reorderable_segment(self):
        # Top/bottom edges are no-ops. A handle-less separator splits reorderable segments.
        self.page.locator('[data-template-id="a"] .template-drag-handle').focus()
        h=self.page.locator('[data-template-id="a"] .template-drag-handle')
        h.press("Space"); h.press("ArrowUp")
        self.assertEqual(self.order(), ["a", "b", "c", "d"])
        h.press("Escape")
        self.page.locator('[data-template-id="c"] .template-drag-handle').focus()
        self.page.locator('[data-template-id="c"] .template-drag-handle').press("Space")
        self.page.evaluate("""()=>{const x=document.createElement('div');x.dataset.templateCard='';x.dataset.templateId='separator';x.innerHTML='<h4>Locked</h4>';document.querySelector('#scope').insertBefore(x,document.querySelector('[data-template-id=c]'));}""")
        self.page.locator('[data-template-id="c"] .template-drag-handle').press("ArrowUp")
        self.assertEqual(self.order(), ["a", "b", "separator", "c", "d"])


def main():
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TemplateReorderBrowserTest)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
