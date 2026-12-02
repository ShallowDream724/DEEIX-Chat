package com.deeix.chat.filepreview

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlin.math.roundToInt

class DeeixFilePreviewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixFilePreview")

    AsyncFunction("renderPdfPage") { source: String, pageIndex: Int ->
      val context = requireNotNull(appContext.reactContext)
      renderPage(cachedSource(context, source), context.cacheDir, pageIndex)
    }

    View(DeeixVideoPreviewView::class) {
      Events("onLoad", "onError")
      Prop("source") { view: DeeixVideoPreviewView, source: String -> view.open(source) }
    }
  }
}

internal fun cachedSource(context: Context, source: String): File {
  val uri = Uri.parse(source)
  require(uri.scheme == "file")
  val file = File(requireNotNull(uri.path)).canonicalFile
  require(file.path.startsWith(context.cacheDir.canonicalPath + File.separator) && file.isFile)
  return file
}

@Synchronized
private fun renderPage(source: File, cache: File, index: Int): Map<String, Any> {
  val descriptor = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY)
  val renderer = try {
    PdfRenderer(descriptor)
  } catch (error: Exception) {
    descriptor.close()
    throw error
  }
  renderer.use { pdf ->
    pdf.openPage(index).use { page ->
      val scale = 1_600.0 / maxOf(page.width, page.height)
      val width = (page.width * scale).roundToInt().coerceAtLeast(1)
      val height = (page.height * scale).roundToInt().coerceAtLeast(1)
      val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      try {
        bitmap.eraseColor(Color.WHITE)
        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
        val result = File.createTempFile("deeix-pdf-", ".png", cache)
        try {
          result.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
          return mapOf("uri" to Uri.fromFile(result).toString(), "pageCount" to pdf.pageCount)
        } catch (error: Exception) {
          result.delete()
          throw error
        }
      } finally {
        bitmap.recycle()
      }
    }
  }
}
