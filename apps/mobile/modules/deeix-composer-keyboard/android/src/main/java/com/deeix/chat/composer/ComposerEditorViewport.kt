package com.deeix.chat.composer

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.SystemClock
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import kotlin.math.roundToInt

private const val scrollbarColor = 0x9988888C.toInt()
private const val scrollbarDelay = 140L
private const val scrollbarFade = 160L

internal class ComposerEditorViewport(val input: EditText, private val owner: View, expanded: Boolean) : TextWatcher {
  private data class EditorState(val revision: Int, val selectionStart: Int, val selectionEnd: Int)

  private data class Viewport(val offset: Int, val lineInset: Int, val state: EditorState)

  private val scrollbarWidth = (2 * input.resources.displayMetrics.density).roundToInt().coerceAtLeast(1)
  private val legacyPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = scrollbarColor }
  private var lastLegacyScroll = -1L
  private var textRevision = 0
  private var replacedText: String? = null
  private var expanded = expanded
  private var compactViewport: Viewport? = null
  private var initialExpandedState: EditorState? = null
  private var touchedScrollState: EditorState? = null
  private var dragged = false
  private var pendingViewport: Viewport? = null

  init {
    input.isVerticalScrollBarEnabled = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      input.scrollBarStyle = View.SCROLLBARS_INSIDE_OVERLAY
      input.verticalScrollbarThumbDrawable = GradientDrawable().apply {
        setColor(scrollbarColor)
        cornerRadius = scrollbarWidth / 2f
      }
      input.verticalScrollbarTrackDrawable = null
      input.scrollBarSize = scrollbarWidth
      input.isScrollbarFadingEnabled = true
      input.scrollBarDefaultDelayBeforeFade = scrollbarDelay.toInt()
      input.scrollBarFadeDuration = scrollbarFade.toInt()
    }
    input.addTextChangedListener(this)
    input.setOnScrollChangeListener { _, _, y, _, oldY ->
      if (y != oldY && pendingViewport == null) {
        if (input.canScrollVertically(-1) || input.canScrollVertically(1)) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            input.isVerticalScrollBarEnabled = true
          } else {
            lastLegacyScroll = SystemClock.uptimeMillis()
            owner.invalidate()
          }
        }
      }
    }
  }

  fun dispose() {
    input.removeTextChangedListener(this)
    input.setOnScrollChangeListener(null)
    input.isVerticalScrollBarEnabled = false
  }

  fun resize(value: Boolean) {
    if (expanded == value) return
    val state = editorState()
    pendingViewport = if (value) {
      initialExpandedState = state
      captureViewport(state).also { compactViewport = it }
    } else {
      val current = compactViewport?.takeIf { it.state == state }
        ?: if (state == initialExpandedState || state == touchedScrollState) captureViewport(state) else null
      compactViewport = null
      initialExpandedState = null
      touchedScrollState = null
      dragged = false
      current
    }
    expanded = value
    if (pendingViewport != null) owner.invalidate()
  }

  private fun editorState() = EditorState(textRevision, input.selectionStart, input.selectionEnd)

  private fun captureViewport(state: EditorState): Viewport? {
    val layout = input.layout ?: return null
    val line = layout.getLineForVertical(input.scrollY)
    return Viewport(layout.getLineStart(line), input.scrollY - layout.getLineTop(line), state)
  }

  fun restoreAfterLayout() {
    val viewport = pendingViewport ?: return
    val layout = input.layout ?: return
    // TextView brings the caret into view in pre-draw. Restore after that pass using
    // the top visible character, since changing the width can rewrap the same text.
    if (viewport.state == editorState() && textAreaHeight() > 0) {
      val line = layout.getLineForOffset(viewport.offset.coerceAtMost(layout.text.length))
      val top = layout.getLineTop(line)
      val lineInset = viewport.lineInset.coerceIn(0, (layout.getLineBottom(line) - top - 1).coerceAtLeast(0))
      val maxScroll = (layout.height - textAreaHeight()).coerceAtLeast(0)
      input.scrollTo(input.scrollX, (top + lineInset).coerceAtMost(maxScroll))
    }
    pendingViewport = null
  }

  fun recordEditorInteraction(before: Int, action: Int) {
    if (!expanded) return
    if (action == MotionEvent.ACTION_DOWN) dragged = false
    if (action == MotionEvent.ACTION_MOVE && before != input.scrollY) dragged = true
    if (dragged || (action == MotionEvent.ACTION_SCROLL && before != input.scrollY)) {
      // Android can move the caret into the visible area on release after a drag.
      compactViewport = null
      touchedScrollState = editorState()
    } else {
      recordCaretChange()
    }
    if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) dragged = false
  }

  fun recordCaretChange() {
    compactViewport?.let { if (it.state != editorState()) compactViewport = null }
  }

  override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {
    replacedText = if (s != null && count == after && count > 0) TextUtils.substring(s, start, start + count) else null
  }

  override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
    // Fabric may replace the backing text with identical characters during a relayout.
    if (before != count || (s != null && count > 0 && replacedText != TextUtils.substring(s, start, start + count))) {
      textRevision++
      compactViewport = null
    }
    replacedText = null
  }

  override fun afterTextChanged(s: Editable?) = Unit

  private fun textAreaHeight() = input.height - input.compoundPaddingTop - input.compoundPaddingBottom

  fun drawLegacyScrollbar(canvas: Canvas) {
    if (lastLegacyScroll < 0L) return
    val elapsed = SystemClock.uptimeMillis() - lastLegacyScroll
    if (elapsed >= scrollbarDelay + scrollbarFade) return
    val layout = input.layout ?: return
    val viewportHeight = textAreaHeight()
    val travel = layout.height - viewportHeight
    if (viewportHeight <= 0 || travel <= 0) return

    val thumbHeight = (viewportHeight.toFloat() * viewportHeight / layout.height)
      .coerceIn((scrollbarWidth * 4).coerceAtMost(viewportHeight).toFloat(), viewportHeight.toFloat())
    val top = input.top + input.compoundPaddingTop +
      (viewportHeight - thumbHeight) * input.scrollY.coerceIn(0, travel) / travel
    val left = if (input.layoutDirection == View.LAYOUT_DIRECTION_RTL) input.left else input.right - scrollbarWidth
    val fade = ((elapsed - scrollbarDelay).coerceAtLeast(0L).toFloat() / scrollbarFade)
    legacyPaint.alpha = ((scrollbarColor ushr 24) * (1f - fade)).roundToInt()
    val radius = scrollbarWidth / 2f
    canvas.drawRoundRect(left.toFloat(), top, (left + scrollbarWidth).toFloat(), top + thumbHeight, radius, radius, legacyPaint)
    owner.postInvalidateDelayed((scrollbarDelay - elapsed).coerceAtLeast(16L))
  }
}
