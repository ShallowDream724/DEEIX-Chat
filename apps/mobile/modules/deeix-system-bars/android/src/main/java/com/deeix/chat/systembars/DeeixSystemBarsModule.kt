package com.deeix.chat.systembars

import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.WindowInsetsController
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class DeeixSystemBarsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixSystemBars")

    View(SystemBarsView::class) {
      Events("onKeyboardInsetChange")
      Prop("dark") { view: SystemBarsView, dark: Boolean -> view.updateBackground(dark) }
      Prop("reportKeyboardInset") { view: SystemBarsView, report: Boolean -> view.reportKeyboardInset(report) }
    }
  }
}

class SystemBarsView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onKeyboardInsetChange by EventDispatcher<Map<String, Float>>()
  private val parentLocation = IntArray(2)
  private val visibleBounds = Rect()
  private val imeType = WindowInsetsCompat.Type.ime()
  private val imeAnimations = mutableSetOf<WindowInsetsAnimationCompat>()
  private val parentLayoutListener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
    reportAfterLayout()
  }
  private var measuredParent: View? = null
  private var darkBackground: Boolean? = null
  private var reporting = false
  private var lastHeight = -1

  init {
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      reportAfterLayout()
      insets
    }
    ViewCompat.setWindowInsetsAnimationCallback(
      this,
      object : WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
          if (animation.typeMask and imeType != 0) imeAnimations.add(animation)
        }

        override fun onProgress(
          insets: WindowInsetsCompat,
          runningAnimations: MutableList<WindowInsetsAnimationCompat>,
        ): WindowInsetsCompat {
          if (imeAnimations.isNotEmpty()) publishKeyboardInset(insets)
          return insets
        }

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
          if (imeAnimations.remove(animation)) reportAfterLayout()
        }
      },
    )
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    measuredParent = parent as? View
    measuredParent?.addOnLayoutChangeListener(parentLayoutListener)
    ViewCompat.requestApplyInsets(this)
    post { applyAppearance() }
    reportAfterLayout()
  }

  override fun onDetachedFromWindow() {
    measuredParent?.removeOnLayoutChangeListener(parentLayoutListener)
    measuredParent = null
    imeAnimations.clear()
    lastHeight = -1
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) applyAppearance()
  }

  fun updateBackground(dark: Boolean) {
    darkBackground = dark
    applyAppearance()
  }

  fun reportKeyboardInset(report: Boolean) {
    reporting = report
    lastHeight = -1
    reportAfterLayout()
  }

  @Suppress("DEPRECATION")
  private fun applyAppearance() {
    val dark = darkBackground ?: return
    if (!isAttachedToWindow) return

    val activityWindow = appContext.currentActivity?.window?.takeIf { it.decorView === rootView }
    if (activityWindow != null) {
      when {
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O -> activityWindow.navigationBarColor = Color.rgb(27, 27, 27)
        Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM -> activityWindow.navigationBarColor = Color.TRANSPARENT
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) activityWindow.isNavigationBarContrastEnforced = false
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
        WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
      windowInsetsController?.setSystemBarsAppearance(if (dark) 0 else mask, mask)
    } else {
      var mask = SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
      // Older Dialog windows use a platform or React Native navigation scrim of their own.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && (activityWindow != null || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q)) {
        mask = mask or SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
      }
      rootView.systemUiVisibility = (rootView.systemUiVisibility and mask.inv()) or (if (dark) 0 else mask)
    }
  }

  private fun reportAfterLayout() {
    if (!reporting || !isAttachedToWindow || imeAnimations.isNotEmpty()) return
    post {
      if (imeAnimations.isEmpty()) {
        ViewCompat.getRootWindowInsets(this)?.let(::publishKeyboardInset)
      }
    }
  }

  private fun publishKeyboardInset(insets: WindowInsetsCompat) {
    if (!reporting || !isAttachedToWindow) return
    val imeBottom = insets.getInsets(imeType).bottom
    val systemBottom = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom
    val height = if (imeBottom > systemBottom) measureObstruction(imeBottom, systemBottom) else 0
    if (height == lastHeight) return
    lastHeight = height
    onKeyboardInsetChange(mapOf("height" to height / resources.displayMetrics.density))
  }

  private fun measureObstruction(imeBottom: Int, systemBottom: Int): Int {
    val container = measuredParent?.takeIf { it.height > 0 } ?: return imeBottom - systemBottom
    container.getLocationOnScreen(parentLocation)
    val containerBottom = parentLocation[1] + container.height
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val windowBottom = appContext.currentActivity?.windowManager?.currentWindowMetrics?.bounds?.bottom
      if (windowBottom != null) {
        // Ignore the portion of the parent already covered by the normal navigation inset.
        val usableBottom = minOf(containerBottom, windowBottom - systemBottom)
        return (usableBottom - (windowBottom - imeBottom)).coerceAtLeast(0)
      }
    }
    // Legacy resize exposes the keyboard top in the screen's visible display frame.
    container.getWindowVisibleDisplayFrame(visibleBounds)
    return (containerBottom - visibleBounds.bottom - systemBottom).coerceIn(0, imeBottom - systemBottom)
  }
}
