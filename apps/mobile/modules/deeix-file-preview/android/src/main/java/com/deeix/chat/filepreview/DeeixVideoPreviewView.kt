package com.deeix.chat.filepreview

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.view.Gravity
import android.view.ViewGroup.LayoutParams
import android.widget.FrameLayout
import android.widget.MediaController
import android.widget.VideoView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

@SuppressLint("ViewConstructor")
class DeeixVideoPreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onLoad by EventDispatcher<Unit>()
  private val onError by EventDispatcher<Unit>()
  private val controller = MediaController(context)
  private val video = VideoView(context)
  private val frame = FrameLayout(context)
  private var source: String? = null

  init {
    setBackgroundColor(Color.BLACK)
    addView(frame)
    frame.addView(video, FrameLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER))
    video.setMediaController(controller)
    video.setOnPreparedListener {
      video.seekTo(1)
      onLoad(Unit)
    }
    video.setOnErrorListener { _, _, _ ->
      controller.hide()
      onError(Unit)
      true
    }
  }

  fun open(uri: String) {
    if (source == uri) return
    source = uri
    try {
      video.setVideoURI(Uri.fromFile(cachedSource(context, uri)))
    } catch (_: Exception) {
      onError(Unit)
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    measureChild(frame, widthMeasureSpec, heightMeasureSpec)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    frame.layout(0, 0, right - left, bottom - top)
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility != VISIBLE) {
      controller.hide()
      video.pause()
    }
  }

  override fun onDetachedFromWindow() {
    controller.hide()
    video.stopPlayback()
    super.onDetachedFromWindow()
  }
}
