package com.deeix.imageinput

import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.sqrt

internal suspend fun captureConversationView(
  context: ReactContext,
  reactTag: Int,
  destination: String,
): Map<String, Int> {
  val uri = Uri.parse(destination)
  require(uri.scheme == "file" && uri.authority.isNullOrEmpty()) { "截图保存位置无效。" }
  val output = File(requireNotNull(uri.path)).canonicalFile
  val sessionCache = File(context.cacheDir, "deeix-session-cache").canonicalFile
  require(output.extension.equals("png", ignoreCase = true) &&
    output.path.startsWith(sessionCache.path + File.separator) &&
    output.parentFile?.isDirectory == true) { "截图保存位置无效。" }

  var allocated: Bitmap? = null
  val temporary = File(output.parentFile, output.name + ".part")
  try {
    val image = withContext(Dispatchers.Main.immediate) {
      val manager = requireNotNull(UIManagerHelper.getUIManagerForReactTag(context, reactTag))
      val view = requireNotNull(manager.resolveView(reactTag)) { "截图内容还未完成布局。" }
      require(view.width > 0 && view.height > 0) { "截图内容还未完成布局。" }
      val density = context.resources.displayMetrics.density
      val width = view.width / density
      val height = view.height / density
      val scale = minOf(2.0, 16_384.0 / max(width, height), sqrt(12.0 * 1024 * 1024 / (width * height)))
      require(scale >= 1) { "截图过长，请减少所选消息。" }
      val bitmap = Bitmap.createBitmap(max(1, (width * scale).toInt()), max(1, (height * scale).toInt()), Bitmap.Config.ARGB_8888)
      allocated = bitmap
      val canvas = Canvas(bitmap)
      canvas.scale(bitmap.width.toFloat() / view.width, bitmap.height.toFloat() / view.height)
      view.draw(canvas)
      bitmap
    }
    return withContext(Dispatchers.IO) {
      temporary.outputStream().use { stream ->
        check(image.compress(Bitmap.CompressFormat.PNG, 100, stream)) { "无法保存截图。" }
      }
      check(temporary.renameTo(output)) { "无法保存截图。" }
      mapOf("width" to image.width, "height" to image.height)
    }
  } finally {
    allocated?.recycle()
    temporary.delete()
  }
}
