package com.deeix.chat.systembars

import android.content.Context
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
import android.view.Window
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.facebook.react.uimanager.IllegalViewOperationException
import com.facebook.react.views.modal.ReactModalHostView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class DeeixSystemBarsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixSystemBars")

    AsyncFunction("measureOverlayAnchor") { anchorTag: Int, overlayTag: Int ->
      val anchor = attachedView(anchorTag) ?: return@AsyncFunction null
      val overlay = attachedView(overlayTag) ?: return@AsyncFunction null
      val anchorLocation = IntArray(2)
      val overlayLocation = IntArray(2)
      // The Activity and a React Native Modal have separate Android windows.
      anchor.getLocationOnScreen(anchorLocation)
      overlay.getLocationOnScreen(overlayLocation)
      val density = overlay.resources.displayMetrics.density
      mapOf(
        "x" to (anchorLocation[0] - overlayLocation[0]) / density,
        "y" to (anchorLocation[1] - overlayLocation[1]) / density,
        "width" to anchor.width / density,
        "height" to anchor.height / density,
      )
    }.runOnQueue(Queues.MAIN)

    View(SystemBarsView::class) {
      Events("onKeyboardInsetChange")
      Prop("dark") { view: SystemBarsView, dark: Boolean -> view.updateIconContrast(dark) }
      Prop("barBackground") { view: SystemBarsView, color: Int? -> view.updateBackground(color) }
      Prop("reportKeyboardInset") { view: SystemBarsView, report: Boolean -> view.reportKeyboardInset(report) }
    }
  }

  private fun attachedView(tag: Int): View? = try {
    appContext.findView<View>(tag)?.takeIf { it.isAttachedToWindow && it.width > 0 && it.height > 0 }
  } catch (_: IllegalViewOperationException) {
    null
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
  private var attachedWindow: Window? = null
  private var darkBackground: Boolean? = null
  private var backgroundColor: Int? = null
  private var reporting = false
  private var lastHeight = -1

  init {
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyAppearance()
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
    attachedWindow = null
    imeAnimations.clear()
    lastHeight = -1
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) applyAppearance()
  }

  fun updateIconContrast(dark: Boolean) {
    darkBackground = dark
    applyAppearance()
  }

  fun updateBackground(color: Int?) {
    backgroundColor = color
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
    val window = findWindow() ?: return
    val decor = window.decorView
    val color = backgroundColor
    if (color != null && (decor.background as? ColorDrawable)?.color != color) {
      // Match the screen if window resizing or the device exposes the decor behind the React root.
      window.setBackgroundDrawable(ColorDrawable(color))
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      if (window.isStatusBarContrastEnforced) window.isStatusBarContrastEnforced = false
      if (window.isNavigationBarContrastEnforced) window.isNavigationBarContrastEnforced = false
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      val navigationColor = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Color.TRANSPARENT else Color.rgb(27, 27, 27)
      if (window.statusBarColor != Color.TRANSPARENT) window.statusBarColor = Color.TRANSPARENT
      if (window.navigationBarColor != navigationColor) window.navigationBarColor = navigationColor
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && window.navigationBarDividerColor != Color.TRANSPARENT) {
        window.navigationBarDividerColor = Color.TRANSPARENT
      }
    }

    val controller = WindowInsetsControllerCompat(window, decor)
    if (controller.isAppearanceLightStatusBars == dark) controller.isAppearanceLightStatusBars = !dark
    if (controller.isAppearanceLightNavigationBars == dark) controller.isAppearanceLightNavigationBars = !dark
  }

  private fun findWindow(): Window? {
    if (!isAttachedToWindow) return null
    val decor = rootView
    attachedWindow?.takeIf { it.decorView === decor }?.let { return it }
    val activityWindow = appContext.currentActivity?.window
    if (activityWindow?.decorView === decor) return activityWindow.also { attachedWindow = it }

    // React Native forwards a modal's children to a Dialog root with the host's React tag.
    val dialogRoot = generateSequence(parent) { it.parent }
      .filterIsInstance<ReactModalHostView.DialogRootViewGroup>()
      .firstOrNull() ?: return null
    val host = try {
      appContext.findView<ReactModalHostView>(dialogRoot.id)
    } catch (_: IllegalViewOperationException) {
      null
    }
    return host?.dialog?.window?.takeIf { it.decorView === decor }?.also { attachedWindow = it }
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
      val windowBottom = findWindow()?.windowManager?.currentWindowMetrics?.bounds?.bottom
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
