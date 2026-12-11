package com.archanaberry.mochiberry.ide.android

import android.content.Context
import android.graphics.Rect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.WebView

/**
 * WebView whose text-selection toolbar (Copy / Paste / Select all ...) gets one more item,
 * "Menu", that opens the IDE's own context menu (window.__mbbOpenSelectionMenu in
 * touchTiming.js). A finger long-press in a text field therefore never opens the IDE menu by
 * itself -- selecting and dragging the handles stays undisturbed -- and the IDE menu is one tap
 * away in the system toolbar.
 */
class SelectionMenuWebView(context: Context) : WebView(context) {

    override fun startActionMode(callback: ActionMode.Callback?): ActionMode? =
        super.startActionMode(callback?.let { wrap(it) })

    override fun startActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? =
        super.startActionMode(callback?.let { wrap(it) }, type)

    private fun wrap(inner: ActionMode.Callback): ActionMode.Callback = object : ActionMode.Callback2() {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            val ok = inner.onCreateActionMode(mode, menu)
            addMenuItem(menu)
            return ok
        }

        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
            val changed = inner.onPrepareActionMode(mode, menu)
            // Chromium rebuilds its items here; put ours back if they were cleared
            val added = addMenuItem(menu)
            return changed || added
        }

        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            if (item.itemId == MENU_ID) {
                evaluateJavascript(
                    "window.__mbbOpenSelectionMenu ? window.__mbbOpenSelectionMenu() : false",
                    null
                )
                mode.finish()
                return true
            }
            return inner.onActionItemClicked(mode, item)
        }

        override fun onDestroyActionMode(mode: ActionMode) = inner.onDestroyActionMode(mode)

        override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
            if (inner is ActionMode.Callback2) inner.onGetContentRect(mode, view, outRect)
            else super.onGetContentRect(mode, view, outRect)
        }
    }

    /** @return true if the item had to be (re)added */
    private fun addMenuItem(menu: Menu): Boolean {
        if (menu.findItem(MENU_ID) != null) return false
        menu.add(Menu.NONE, MENU_ID, MENU_ORDER, Lang.t("android.menu", "Menu"))
            .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
        return true
    }

    private companion object {
        const val MENU_ID = 0x4d42_4d4e // "MBMN"
        const val MENU_ORDER = 1000 // after the system items
    }
}
