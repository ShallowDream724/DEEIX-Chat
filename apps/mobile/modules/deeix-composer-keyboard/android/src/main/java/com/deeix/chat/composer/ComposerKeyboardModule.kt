package com.deeix.chat.composer

import android.content.Context
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class ComposerKeyboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixComposerKeyboard")

    View(ComposerKeyboardView::class) {
      Events("onKeyboardSubmit")
      Prop("submitWithEnter") { view: ComposerKeyboardView, submit: Boolean ->
        view.submitWithEnter = submit
      }
    }
  }
}

class ComposerKeyboardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var submitWithEnter = true
  private val onKeyboardSubmit by EventDispatcher<Map<String, String>>()
  private var composingEnterDownTime: Long? = null
  private var submittedEnterDownTime: Long? = null

  // React Native lays out the input and voice overlay independently.
  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    if (child is EditText) {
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

  override fun dispatchKeyEventPreIme(event: KeyEvent): Boolean {
    if (event.isHardwareEnter() && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
      // Some IMEs clear their composing span before passing the candidate's Enter through.
      val input = findFocus() as? EditText
      composingEnterDownTime = event.downTime.takeIf { input?.hasComposingText() == true }
    }
    return super.dispatchKeyEventPreIme(event)
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!event.isHardwareEnter()) return super.dispatchKeyEvent(event)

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
