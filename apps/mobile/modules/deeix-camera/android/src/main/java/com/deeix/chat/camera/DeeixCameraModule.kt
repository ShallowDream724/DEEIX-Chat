package com.deeix.chat.camera

import android.view.ViewGroup
import expo.modules.camera.ExpoCameraView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DeeixCameraModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixCamera")

    AsyncFunction("getCapabilities") { viewTag: Int ->
      val preview = appContext.findView<ViewGroup>(viewTag)
      val camera = preview?.getChildAt(0) as? ExpoCameraView
      val info = camera?.camera?.cameraInfo ?: return@AsyncFunction null
      mapOf(
        "maxZoomRatio" to (info.zoomState.value?.maxZoomRatio?.toDouble() ?: 1.0),
        "hasFlash" to info.hasFlashUnit()
      )
    }.runOnQueue(Queues.MAIN)
  }
}
