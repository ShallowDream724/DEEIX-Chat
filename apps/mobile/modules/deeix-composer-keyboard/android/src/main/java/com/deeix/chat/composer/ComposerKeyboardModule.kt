package com.deeix.chat.composer

import android.content.Context
import android.graphics.Canvas
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class ComposerKeyboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixComposerKeyboard")

    AsyncFunction("setDictationEditorMode") { inputTag: Int, recordingID: Int, mode: String ->
      val input = appContext.findView<EditText>(inputTag) ?: return@AsyncFunction
      (input.parent as? ComposerKeyboardView)?.setDictationEditorMode(input, recordingID, mode)
    }.runOnQueue(Queues.MAIN)

    View(ComposerKeyboardView::class) {
      Events("onKeyboardSubmit")
      Prop("submitWithEnter") { view: ComposerKeyboardView, submit: Boolean ->
        view.submitWithEnter = submit
      }
      Prop("expanded") { view: ComposerKeyboardView, expanded: Boolean ->
        view.setExpanded(expanded)
      }
    }
  }
}

class ComposerKeyboardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private data class DictationEditor(
    val input: EditText,
    val recordingID: Int,
    val showSoftInputOnFocus: Boolean,
    val silentlyFocused: Boolean,
  )

  var submitWithEnter = true
  private val onKeyboardSubmit by EventDispatcher<Map<String, String>>()
  private var composingEnterDownTime: Long? = null
  private var submittedEnterDownTime: Long? = null
  private var dictationEditor: DictationEditor? = null
  private var expanded = false
  private var editorViewport: ComposerEditorViewport? = null

  fun setExpanded(value: Boolean) {
    if (expanded == value) return
    expanded = value
    editorViewport?.resize(value)
  }

  fun setDictationEditorMode(input: EditText, recordingID: Int, mode: String) {
    val current = dictationEditor
    if (mode == "recording") {
      if (current?.recordingID == recordingID && current.input === input) return
      current?.let { finishDictationEditor(it, false) }
      if (!input.isEnabled || !input.isAttachedToWindow) return
      val showSoftInput = input.showSoftInputOnFocus
      val keyboardHidden = !input.isImeVisible()
      if (keyboardHidden) input.showSoftInputOnFocus = false
      val silentlyFocused = keyboardHidden && !input.hasFocus() && input.requestFocus()
      dictationEditor = DictationEditor(input, recordingID, showSoftInput, silentlyFocused)
    } else if (current?.recordingID == recordingID && current.input === input) {
      finishDictationEditor(current, mode == "editing")
    }
  }

  private fun finishDictationEditor(editor: DictationEditor, editing: Boolean) {
    dictationEditor = null
    val input = editor.input
    if (editor.silentlyFocused && !editing) input.clearFocus()
    input.showSoftInputOnFocus = editor.showSoftInputOnFocus
    if (!editing || !input.isEnabled || !editor.showSoftInputOnFocus || input.isImeVisible()) return
    if (!input.hasFocus()) input.requestFocus()
    input.post {
      if (dictationEditor == null && input.isAttachedToWindow && input.hasFocus()) {
        input.context.getSystemService(InputMethodManager::class.java)
          ?.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
      }
    }
  }

  private fun EditText.isImeVisible(): Boolean =
    ViewCompat.getRootWindowInsets(this)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  // Fabric measures and lays out the input and overlay independently. ExpoView's
  // LinearLayout measurement would shrink the EditText's internal text layout.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (child is EditText) {
      editorViewport?.dispose()
      editorViewport = ComposerEditorViewport(child, this, expanded)
      // The React Native editor action also runs on bare hardware Enter. The wrapper
      // handles hardware keys after the IME and reserves this listener for soft Send.
      child.setOnEditorActionListener { _, action, event ->
        if (action == EditorInfo.IME_ACTION_NEXT || action == EditorInfo.IME_ACTION_PREVIOUS) {
          return@setOnEditorActionListener true
        }
        val softSend = action == EditorInfo.IME_ACTION_SEND || action == EditorInfo.IME_NULL
        if (submitWithEnter && softSend && (event == null || event.isFromIme())) {
          if ((event == null || event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) &&
            child.isEnabled && child.hasFocus() && !child.hasComposingText()
          ) {
            submit(child)
          }
          true
        } else {
          false
        }
      }
    }
  }

  override fun onViewRemoved(child: View) {
    editorViewport?.takeIf { it.input === child }?.let {
      it.dispose()
      editorViewport = null
    }
    dictationEditor?.takeIf { it.input === child }?.let { finishDictationEditor(it, false) }
    super.onViewRemoved(child)
  }

  override fun dispatchDraw(canvas: Canvas) {
    editorViewport?.restoreAfterLayout()
    super.dispatchDraw(canvas)
    editorViewport?.drawLegacyScrollbar(canvas)
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val viewport = editorViewport ?: return super.dispatchTouchEvent(event)
    val scrollY = viewport.input.scrollY
    val handled = super.dispatchTouchEvent(event)
    viewport.recordEditorInteraction(scrollY, event.actionMasked)
    return handled
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    val viewport = editorViewport ?: return super.dispatchGenericMotionEvent(event)
    val scrollY = viewport.input.scrollY
    val handled = super.dispatchGenericMotionEvent(event)
    viewport.recordEditorInteraction(scrollY, event.actionMasked)
    return handled
  }

  override fun dispatchKeyEventPreIme(event: KeyEvent): Boolean {
    if (event.isHardwareEnter() && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
      // Some IMEs clear their composing span before passing the candidate's Enter through.
      val input = findFocus() as? EditText
      composingEnterDownTime = event.downTime.takeIf { input?.hasComposingText() == true }
    }
    return super.dispatchKeyEventPreIme(event)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!event.isHardwareEnter()) {
      val handled = super.dispatchKeyEvent(event)
      editorViewport?.recordCaretChange()
      return handled
    }

    if (submittedEnterDownTime == event.downTime) {
      if (event.action == KeyEvent.ACTION_UP) submittedEnterDownTime = null
      return true
    }

    val input = findFocus() as? EditText
    val matches = if (submitWithEnter) event.hasNoModifiers() else event.hasModifiers(KeyEvent.META_CTRL_ON)
    if (matches && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 &&
      input != null && input.isEnabled && !input.hasComposingText() && composingEnterDownTime != event.downTime
    ) {
      submittedEnterDownTime = event.downTime
      submit(input)
      return true
    }
    return super.dispatchKeyEvent(event)
  }

  private fun submit(input: EditText) {
    onKeyboardSubmit(mapOf("text" to input.text.toString()))
  }

  private fun EditText.hasComposingText(): Boolean =
    BaseInputConnection.getComposingSpanStart(text) >= 0

  private fun KeyEvent.isFromIme(): Boolean =
    flags and (KeyEvent.FLAG_SOFT_KEYBOARD or KeyEvent.FLAG_EDITOR_ACTION) != 0

  private fun KeyEvent.isHardwareEnter(): Boolean =
    (keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) && !isFromIme()
}
