package com.deeix.questioncrop

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.IOException
import kotlin.math.roundToInt
import kotlin.math.sqrt

private const val MAX_PAGES = 6
private const val MAX_REGIONS = 24
private const val MAX_SOURCE_BYTES = 64L * 1024 * 1024
private const val MAX_TOTAL_SOURCE_BYTES = 128L * 1024 * 1024
private const val MAX_SOURCE_PIXELS = 64L * 1024 * 1024
private const val MAX_WORKING_BYTES = 64L * 1024 * 1024
private const val MAX_OUTPUT_PIXELS = 5_500_000L
private const val MAX_OUTPUT_BYTES = 4 * 1024 * 1024
private const val MIN_OUTPUT_BYTES = 64 * 1024
private const val PAGE_EDGE = 2600.0
private const val COMPOSITION_WIDTH = 2400.0
private const val COMPOSITION_HEIGHT = 6144.0
private const val REGION_GAP = 18.0
internal const val GRID_SIZE = 1000.0
private const val THUMBNAIL_EDGE = 480.0

private data class Page(
  val file: File,
  val width: Int,
  val height: Int,
  val orientation: Int,
  val crops: List<RectF>
)

private data class Piece(val source: RectF, val width: Double, val height: Double)
private data class Draw(val source: RectF, val target: RectF)
private data class Layout(val width: Int, val height: Int, val pages: List<List<Draw>>)

internal class QuestionCropRenderer(
  private val context: Context,
  private val cache: File,
  private val checkpoint: () -> Unit
) {
  fun render(request: List<QuestionCropPage>, output: File, maxBytes: Int): Pair<Int, Int> {
    require(request.size in 1..MAX_PAGES && request.all { it.regions.size in 1..MAX_REGIONS } &&
      request.sumOf { it.regions.size } <= MAX_REGIONS) { "请为这道题选择有效的图片区域。" }
    require(maxBytes in MIN_OUTPUT_BYTES..MAX_OUTPUT_BYTES) { "图片大小限制无效。" }
    val staged = mutableListOf<File>()
    try {
      var remainingBytes = MAX_TOTAL_SOURCE_BYTES
      val pages = request.map { input ->
        checkpoint()
        val file = openSource(Uri.parse(input.uri), minOf(remainingBytes, MAX_SOURCE_BYTES), staged)
        remainingBytes -= file.length()
        inspect(file, input.regions)
      }
      val workingBytes = minOf(MAX_WORKING_BYTES, Runtime.getRuntime().maxMemory() / 3)
      val layout = layout(pages, minOf(MAX_OUTPUT_PIXELS, workingBytes / 8))
      val result = Bitmap.createBitmap(layout.width, layout.height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
      try {
        val canvas = Canvas(result)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        // Allow up to eight bytes per decoded pixel for wide-gamut inputs.
        val decodePixels = (workingBytes - layout.width.toLong() * layout.height * 4) / 8
        for ((index, page) in pages.withIndex()) {
          checkpoint()
          drawPage(page, layout.pages[index], canvas, paint, decodePixels)
        }
        return encode(result, output, maxBytes)
      } finally {
        if (!result.isRecycled) result.recycle()
      }
    } finally {
      staged.forEach { it.delete() }
    }
  }

  fun propose(uri: Uri): List<List<Double>> {
    val staged = mutableListOf<File>()
    try {
      val page = inspect(openSource(uri, MAX_SOURCE_BYTES, staged), emptyList())
      val scale = minOf(1.0, THUMBNAIL_EDGE / maxOf(page.width, page.height))
      val width = maxOf(1, (page.width * scale).roundToInt())
      val height = maxOf(1, (page.height * scale).roundToInt())
      val thumbnail = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.WHITE) }
      try {
        val frame = Draw(RectF(0f, 0f, page.width.toFloat(), page.height.toFloat()), RectF(0f, 0f, width.toFloat(), height.toFloat()))
        drawPage(page, listOf(frame), Canvas(thumbnail), Paint(Paint.FILTER_BITMAP_FLAG), 4L * 480 * 480)
        checkpoint()
        return proposeDocumentRegions(thumbnail, checkpoint)
      } finally {
        thumbnail.recycle()
      }
    } finally {
      staged.forEach { it.delete() }
    }
  }

  private fun openSource(uri: Uri, limit: Long, staged: MutableList<File>): File {
    if (uri.scheme == "file" && uri.authority.isNullOrEmpty()) {
      val file = File(requireNotNull(uri.path))
      require(file.isFile && file.length() in 1..limit) { "图片不可读或超过可处理的大小。" }
      return file
    }
    require(uri.scheme == "content") { "无法读取选择的图片。" }
    val file = File.createTempFile("source-", ".img", cache)
    staged.add(file)
    val input = requireNotNull(context.contentResolver.openInputStream(uri)) { "无法读取选择的图片。" }
    input.use { source ->
      file.outputStream().buffered().use { destination ->
        val buffer = ByteArray(64 * 1024)
        var size = 0L
        while (true) {
          checkpoint()
          val count = source.read(buffer)
          if (count < 0) break
          size += count
          require(size <= limit) { "图片超过可处理的大小。" }
          destination.write(buffer, 0, count)
        }
      }
    }
    return file
  }

  private fun inspect(file: File, regions: List<List<Double>>): Page {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    val width = bounds.outWidth
    val height = bounds.outHeight
    require(width in 1..32768 && height in 1..32768 && width.toLong() * height <= MAX_SOURCE_PIXELS) {
      "无法读取图片或图片尺寸过大。"
    }
    val orientation = try {
      ExifInterface(file).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } catch (_: IOException) {
      ExifInterface.ORIENTATION_NORMAL
    }
    val orientedWidth = if (swapsAxes(orientation)) height else width
    val orientedHeight = if (swapsAxes(orientation)) width else height
    return Page(file, orientedWidth, orientedHeight, orientation, regions.map { cropRect(it, orientedWidth, orientedHeight) })
  }

  private fun drawPage(page: Page, draws: List<Draw>, canvas: Canvas, paint: Paint, decodePixels: Long) {
    val scale = draws.maxOf { maxOf(it.target.width() / it.source.width(), it.target.height() / it.source.height()) }
    var sample = 1
    while (1f / (sample * 2) >= scale || sampledPixels(page, sample) > decodePixels) sample *= 2
    val options = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inScaled = false
      if (Build.VERSION.SDK_INT >= 26) inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
    }
    val bitmap = requireNotNull(BitmapFactory.decodeFile(page.file.absolutePath, options)) { "无法解码选择的图片。" }
    try {
      val orientation = orientationMatrix(page.orientation, bitmap.width, bitmap.height)
      val swapsAxes = swapsAxes(page.orientation)
      val orientedWidth = if (swapsAxes) bitmap.height else bitmap.width
      val orientedHeight = if (swapsAxes) bitmap.width else bitmap.height
      orientation.postScale(page.width.toFloat() / orientedWidth, page.height.toFloat() / orientedHeight)

      for ((source, target) in draws) {
        checkpoint()
        val matrix = Matrix(orientation).apply {
          postTranslate(-source.left, -source.top)
          postScale(target.width() / source.width(), target.height() / source.height())
          postTranslate(target.left, target.top)
        }
        val saved = canvas.save()
        canvas.clipRect(target)
        canvas.drawBitmap(bitmap, matrix, paint)
        canvas.restoreToCount(saved)
      }
    } finally {
      bitmap.recycle()
    }
  }

  private fun encode(result: Bitmap, output: File, maxBytes: Int): Pair<Int, Int> {
    var bitmap = result
    try {
      repeat(4) { pass ->
        for (quality in listOf(92, 84, 76)) {
          checkpoint()
          output.outputStream().buffered().use { stream ->
            check(bitmap.compress(Bitmap.CompressFormat.JPEG, quality, stream)) { "无法导出题目图片。" }
          }
          checkpoint()
          if (output.length() in 1..maxBytes.toLong()) return bitmap.width to bitmap.height
        }
        if (pass < 3) {
          val scale = (sqrt(maxBytes.toDouble() / output.length()) * 0.95).coerceIn(0.45, 0.82)
          val smaller = Bitmap.createScaledBitmap(bitmap, maxOf(1, (bitmap.width * scale).roundToInt()),
            maxOf(1, (bitmap.height * scale).roundToInt()), true)
          if (smaller !== bitmap) bitmap.recycle()
          bitmap = smaller
        }
      }
      error("题目图片超过可用大小，请缩小选区。")
    } finally {
      if (bitmap !== result) bitmap.recycle()
    }
  }
}

private fun sampledPixels(page: Page, sample: Int): Long =
  ((page.width + sample - 1L) / sample) * ((page.height + sample - 1L) / sample)

private fun cropRect(box: List<Double>, width: Int, height: Int): RectF {
  require(box.size == 4 && box.all { it.isFinite() && it in 0.0..GRID_SIZE }) { "题目选区无效。" }
  val (top, left, bottom, right) = box
  require(top < bottom && left < right) { "题目选区无效。" }
  // Leave extra room at the start of the line for a tightly marked question number.
  return RectF(
    ((left - 16).coerceAtLeast(0.0) * width / GRID_SIZE).toFloat(),
    ((top - 9).coerceAtLeast(0.0) * height / GRID_SIZE).toFloat(),
    ((right + 8).coerceAtMost(GRID_SIZE) * width / GRID_SIZE).toFloat(),
    ((bottom + 8).coerceAtMost(GRID_SIZE) * height / GRID_SIZE).toFloat()
  )
}

private fun layout(pages: List<Page>, pixelBudget: Long): Layout {
  val piecesByPage = pages.map { page ->
    val scale = minOf(1.0, PAGE_EDGE / page.width)
    page.crops.map { Piece(it, it.width() * scale, it.height() * scale) }
  }
  val pieces = piecesByPage.flatten()
  val width = pieces.maxOf { it.width }
  val height = pieces.sumOf { it.height } + (pieces.size - 1) * REGION_GAP
  val single = pieces.size == 1
  val scale = minOf(1.0, (if (single) PAGE_EDGE else COMPOSITION_WIDTH) / width,
    (if (single) PAGE_EDGE else COMPOSITION_HEIGHT) / height, sqrt(pixelBudget / (width * height)))
  var top = 0.0
  val draws = piecesByPage.map { page ->
    page.map { piece ->
      val target = RectF(0f, (top * scale).toFloat(), maxOf(1f, (piece.width * scale).toFloat()),
        maxOf((top * scale + 1).toFloat(), ((top + piece.height) * scale).toFloat()))
      top += piece.height + REGION_GAP
      Draw(piece.source, target)
    }
  }
  return Layout(maxOf(1, (width * scale).roundToInt()), maxOf(1, (height * scale).roundToInt()), draws)
}

private fun swapsAxes(orientation: Int) = orientation in ExifInterface.ORIENTATION_TRANSPOSE..ExifInterface.ORIENTATION_ROTATE_270

private fun orientationMatrix(orientation: Int, width: Int, height: Int): Matrix {
  val matrix = Matrix()
  when (orientation) {
    ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
    ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
    ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
    ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.setRotate(90f); matrix.postScale(-1f, 1f) }
    ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
    ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.setRotate(90f); matrix.postScale(1f, -1f) }
    ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(270f)
  }
  val bounds = RectF(0f, 0f, width.toFloat(), height.toFloat())
  matrix.mapRect(bounds)
  matrix.postTranslate(-bounds.left, -bounds.top)
  return matrix
}
