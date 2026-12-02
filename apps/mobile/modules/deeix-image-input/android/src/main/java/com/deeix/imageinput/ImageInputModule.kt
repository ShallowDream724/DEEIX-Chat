package com.deeix.imageinput

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.net.Uri
import android.os.Build
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.ceil
import kotlin.math.roundToInt

private const val SOURCE_LIMIT = 64L * 1024 * 1024
private const val PIXEL_LIMIT = 64L * 1024 * 1024
private const val WORKING_LIMIT = 256L * 1024 * 1024
private const val JPEG_QUALITY = 90
private const val THUMBNAIL_BYTES = 512L * 1024
private const val BANK_UPLOAD_LIMIT = 20L * 1024 * 1024

private class SourceNotReady : IOException("图片还未保存，请重新选择。")

private class ImageJob {
  private val cancelled = AtomicBoolean(false)
  val upload = AtomicReference<Call?>()
  var stagedFile: File? = null
  var metadata: ImageMetadata? = null

  fun checkpoint() {
    if (cancelled.get()) throw IllegalStateException("图片准备已取消。")
  }

  fun cancel() {
    cancelled.set(true)
    upload.get()?.cancel()
  }

  fun release() {
    stagedFile?.delete()
    stagedFile = null
    metadata = null
  }
}

class ImageInputModule : Module() {
  private val jobs = ConcurrentHashMap<String, ImageJob>()
  // Decode on one worker. The platform supplies the sampled decode and cannot
  // cancel halfway through one bitmap, so cancellation is checked at stages.
  private val permit = Semaphore(1)
  private val bankClient by lazy {
    OkHttpClient.Builder()
      .followRedirects(false)
      .followSslRedirects(false)
      .retryOnConnectionFailure(false)
      .callTimeout(300, TimeUnit.SECONDS)
      .writeTimeout(300, TimeUnit.SECONDS)
      .build()
  }
  private val context: Context
    get() = requireNotNull(appContext.reactContext)
  private val staging: File
    get() = File(context.cacheDir, "deeix-image-inspection")

  override fun definition() = ModuleDefinition {
    Name("DeeixImageInput")

    OnCreate { staging.listFiles()?.forEach { it.delete() } }

    OnDestroy {
      jobs.values.forEach { it.cancel() }
    }

    AsyncFunction("inspect") Coroutine { id: String, source: String, declaredImage: Boolean ->
      val job = ImageJob()
      check(jobs.putIfAbsent(id, job) == null)
      try {
        withContext(Dispatchers.IO) {
          permit.withPermit { inspectReadable(job, Uri.parse(source), declaredImage) }
        }
      } catch (failure: Exception) {
        jobs.remove(id, job)
        job.release()
        throw failure
      }
    }

    AsyncFunction("prepare") Coroutine { id: String, dimension: Int, destination: String ->
      val job = checkNotNull(jobs[id])
      withContext(Dispatchers.IO) {
        permit.withPermit { prepare(job, dimension, Uri.parse(destination)) }
      }
    }

    AsyncFunction("thumbnail") Coroutine { id: String, source: String, destination: String, dimension: Int ->
      val job = ImageJob()
      check(jobs.putIfAbsent(id, job) == null)
      try {
        withContext(Dispatchers.IO) {
          permit.withPermit { createThumbnail(job, Uri.parse(source), Uri.parse(destination), dimension) }
        }
      } finally {
        jobs.remove(id, job)
        job.release()
      }
    }

    AsyncFunction("putQuestionBankImage") Coroutine { id: String, signedUrl: String ->
      val job = checkNotNull(jobs[id])
      withContext(Dispatchers.IO) { putQuestionBankImage(job, signedUrl) }
    }

    AsyncFunction("captureConversationView") Coroutine { reactTag: Int, destination: String ->
      val reactContext = requireNotNull(appContext.reactContext as? ReactContext) { "截图暂不可用，请重试。" }
      captureConversationView(reactContext, reactTag, destination)
    }

    Function("cancel") { id: String -> jobs[id]?.cancel() }
    Function("release") { id: String -> jobs.remove(id)?.release() }
  }

  private fun createThumbnail(job: ImageJob, source: Uri, destination: Uri, dimension: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) throw UnsupportedOperationException("设备不支持图片缩略图。")
    require(dimension in 1..768)
    require(destination.scheme == "file" && destination.authority.isNullOrEmpty())
    val output = File(requireNotNull(destination.path)).canonicalFile
    require(output.path.startsWith(context.cacheDir.canonicalPath + File.separator))
    val input = when {
      source.scheme == "content" -> ImageDecoder.createSource(context.contentResolver, source)
      source.scheme == "file" && source.authority.isNullOrEmpty() -> ImageDecoder.createSource(File(requireNotNull(source.path)))
      else -> throw IllegalArgumentException("无法读取图片。")
    }
    job.checkpoint()
    val bitmap = ImageDecoder.decodeBitmap(input) { decoder, info, _ ->
      job.checkpoint()
      val width = info.size.width
      val height = info.size.height
      require(width > 0 && height > 0 && width.toLong() * height <= PIXEL_LIMIT) { "图片超过设备的安全解码范围。" }
      val ratio = minOf(1.0, dimension.toDouble() / maxOf(width, height))
      decoder.setTargetSize(maxOf(1, (width * ratio).roundToInt()), maxOf(1, (height * ratio).roundToInt()))
      decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
      decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB))
    }
    try {
      val format = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP
      for (quality in listOf(82, 68)) {
        job.checkpoint()
        output.outputStream().buffered().use { stream ->
          check(bitmap.compress(format, quality, stream)) { "无法导出图片缩略图。" }
        }
        job.checkpoint()
        if (output.length() in 1..THUMBNAIL_BYTES) return
      }
      throw IllegalArgumentException("图片缩略图超过允许的大小。")
    } catch (failure: Throwable) {
      output.delete()
      throw failure
    } finally {
      bitmap.recycle()
    }
  }

  private fun putQuestionBankImage(job: ImageJob, signedUrl: String): Int {
    val file = checkNotNull(job.stagedFile)
    require(file.length() in 1..BANK_UPLOAD_LIMIT)
    val url = signedUrl.toHttpUrlOrNull()
    val host = url?.host.orEmpty()
    val storageHost = host.endsWith(".yun.139.com") || host.endsWith(".mcloud.139.com") ||
      host.matches(Regex("(?:[a-z0-9-]+\\.)*eos[-a-z0-9]*\\.cmecloud\\.cn"))
    require(url != null && url.isHttps && url.port == 443 && storageHost &&
      url.username.isEmpty() && url.password.isEmpty() && url.fragment == null && !url.query.isNullOrEmpty()) {
      "移动云盘返回了无效的图片上传地址。"
    }
    val request = Request.Builder().url(url).put(file.asRequestBody("application/octet-stream".toMediaType())).build()
    val call = bankClient.newCall(request)
    check(job.upload.compareAndSet(null, call))
    try {
      job.checkpoint()
      return call.execute().use { it.code }
    } finally {
      job.upload.compareAndSet(call, null)
    }
  }

  private fun open(uri: Uri): InputStream = when {
    uri.scheme == "content" -> requireNotNull(context.contentResolver.openInputStream(uri)) { "无法读取选择的文件。" }
    uri.scheme == "file" && uri.authority.isNullOrEmpty() -> File(requireNotNull(uri.path)).inputStream()
    else -> throw IllegalArgumentException("无法读取选择的文件。")
  }

  private suspend fun inspectReadable(job: ImageJob, uri: Uri, declaredImage: Boolean): Map<String, Any>? {
    val retries = listOf(70L, 160L, 320L)
    for (wait in retries) {
      try {
        return inspect(job, uri, declaredImage)
      } catch (failure: IOException) {
        if (!declaredImage) throw failure
        job.release()
        delay(wait)
      }
    }
    return inspect(job, uri, declaredImage)
  }

  private fun inspect(job: ImageJob, uri: Uri, declaredImage: Boolean): Map<String, Any>? {
    job.checkpoint()
    return open(uri).buffered(64 * 1024).use { input ->
      input.mark(32)
      val header = ByteArray(12)
      var length = 0
      while (length < header.size) {
        val count = input.read(header, length, header.size - length)
        if (count < 1) break
        length += count
      }
      val format = identifyImage(header.copyOf(length))
      if (format == null) {
        if (!declaredImage) return@use null
        if (length == 0) throw SourceNotReady()
        throw IllegalArgumentException("此图片格式不受支持，请转换为 SDR PNG 或 JPEG。")
      }

      input.reset()
      staging.mkdirs()
      val staged = File.createTempFile("source-", ".img", staging)
      job.stagedFile = staged
      val hash = MessageDigest.getInstance("SHA-256")
      var size = 0L
      staged.outputStream().buffered(64 * 1024).use { output ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          job.checkpoint()
          val read = input.read(buffer)
          if (read < 0) break
          size += read
          if (size > SOURCE_LIMIT) throw IllegalArgumentException("图片超过可处理的源文件大小。")
          output.write(buffer, 0, read)
          hash.update(buffer, 0, read)
        }
      }
      val metadata = inspectContainer(staged, format, job::checkpoint)
      job.metadata = metadata
      mapOf(
        "format" to format.name.lowercase(),
        "animated" to metadata.animated,
        "supportedColor" to (metadata.color != ColorEncoding.UNSUPPORTED &&
          (Build.VERSION.SDK_INT >= 26 || metadata.color == ColorEncoding.SRGB)),
        "sourceSha256" to hash.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) },
        "sourceSizeBytes" to size
      )
    }
  }

  private fun prepare(job: ImageJob, dimension: Int, destination: Uri): Map<String, Any> {
    job.checkpoint()
    require(dimension in 0..32768)
    val staged = checkNotNull(job.stagedFile)
    val meta = checkNotNull(job.metadata)
    require(!meta.animated) { "当前对话无法读取动画，请选择静态图片。" }
    require(meta.color != ColorEncoding.UNSUPPORTED && (Build.VERSION.SDK_INT >= 26 || meta.color == ColorEncoding.SRGB)) {
      "无法安全转换此图片的 HDR 或色彩编码。"
    }
    require(destination.scheme == "file" && destination.authority.isNullOrEmpty())
    val output = File(requireNotNull(destination.path)).canonicalFile
    require(output.path.startsWith(context.cacheDir.canonicalPath + File.separator))
    val rotated = meta.orientation >= 5
    val orientedWidth = if (rotated) meta.height else meta.width
    val orientedHeight = if (rotated) meta.width else meta.height
    val edge = maxOf(orientedWidth, orientedHeight)
    val ratio = if (dimension == 0) 1.0 else minOf(1.0, dimension.toDouble() / edge)
    val width = maxOf(1, (orientedWidth * ratio).roundToInt())
    val height = maxOf(1, (orientedHeight * ratio).roundToInt())
    val jpeg = meta.format == Format.JPEG
    val keep = ratio == 1.0 && meta.orientation == 1 && meta.color == ColorEncoding.SRGB &&
      (jpeg || meta.format == Format.PNG) && meta.precision == 8 && meta.primaryEnd == 0L

    try {
      if (keep) staged.copyTo(output, overwrite = true)
      else encode(job, staged, meta, output, width, height, if (rotated) height else width, if (rotated) width else height)
      job.checkpoint()
      return mapOf("mimeType" to if (jpeg) "image/jpeg" else "image/png", "sizeBytes" to output.length())
    } catch (failure: Throwable) {
      output.delete()
      throw failure
    }
  }

  private fun encode(job: ImageJob, staged: File, meta: ImageMetadata, output: File, width: Int, height: Int, decodeWidth: Int, decodeHeight: Int) {
    var sample = 1
    while (meta.width / (sample * 2) >= decodeWidth && meta.height / (sample * 2) >= decodeHeight) sample *= 2
    val sampledPixels = ceil(meta.width.toDouble() / sample).toLong() * ceil(meta.height.toDouble() / sample).toLong()
    val workingBytes = sampledPixels * (if (meta.precision > 8) 8 else 4) + width.toLong() * height * 4
    val budget = minOf(WORKING_LIMIT, Runtime.getRuntime().maxMemory() / 2)
    require(meta.width.toLong() * meta.height <= PIXEL_LIMIT && workingBytes <= budget) { "图片超过设备的安全解码范围。" }

    val primary = if (meta.primaryEnd > 0) standaloneJpeg(job, staged, meta) else staged
    val options = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inScaled = false
      if (Build.VERSION.SDK_INT >= 26 && meta.color != ColorEncoding.DISPLAY_P3) {
        inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
      }
    }
    try {
      job.checkpoint()
      val decoded = requireNotNull(BitmapFactory.decodeFile(primary.absolutePath, options)) { "无法解码图片。" }
      try {
        job.checkpoint()
        if (Build.VERSION.SDK_INT >= 26 && meta.color == ColorEncoding.DISPLAY_P3 && decoded.colorSpace?.isSrgb == true) {
          // Older PNG decoders ignore cICP. These bytes explicitly describe
          // full-range Display-P3 SDR and must be converted as that color space.
          decoded.setColorSpace(ColorSpace.get(ColorSpace.Named.DISPLAY_P3))
        }
        val jpeg = meta.format == Format.JPEG
        val result = if (Build.VERSION.SDK_INT >= 26) {
          Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888, !jpeg, ColorSpace.get(ColorSpace.Named.SRGB))
        } else {
          Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply { setHasAlpha(!jpeg) }
        }
        try {
          val matrix = orientationMatrix(meta.orientation, decoded.width, decoded.height, width, height)
          Canvas(result).drawBitmap(decoded, matrix, Paint(Paint.FILTER_BITMAP_FLAG))
          job.checkpoint()
          output.outputStream().buffered(64 * 1024).use { stream ->
            check(result.compress(if (jpeg) Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG, JPEG_QUALITY, stream)) {
              "无法导出图片。"
            }
          }
        } finally {
          result.recycle()
        }
      } finally {
        decoded.recycle()
      }
    } finally {
      if (primary !== staged) primary.delete()
    }
  }

  private fun standaloneJpeg(job: ImageJob, source: File, meta: ImageMetadata): File {
    val file = File.createTempFile("primary-", ".jpg", staging)
    try {
      source.inputStream().channel.use { from ->
        file.outputStream().channel.use { to ->
          var offset = 0L
          fun writeUntil(end: Long) {
            while (offset < end) {
              job.checkpoint()
              val count = from.transferTo(offset, end - offset, to)
              check(count > 0)
              offset += count
            }
          }
          for ((start, end) in meta.stripRanges) {
            writeUntil(start)
            offset = end
          }
          writeUntil(meta.primaryEnd)
        }
      }
      return file
    } catch (failure: Throwable) {
      file.delete()
      throw failure
    }
  }
}

internal fun orientationMatrix(orientation: Int, sourceWidth: Int, sourceHeight: Int, width: Int, height: Int): Matrix {
  val matrix = Matrix()
  when (orientation) {
    2 -> matrix.setScale(-1f, 1f)
    3 -> matrix.setRotate(180f)
    4 -> matrix.setScale(1f, -1f)
    5 -> { matrix.setRotate(90f); matrix.postScale(-1f, 1f) }
    6 -> matrix.setRotate(90f)
    7 -> { matrix.setRotate(90f); matrix.postScale(1f, -1f) }
    8 -> matrix.setRotate(270f)
  }
  val bounds = RectF(0f, 0f, sourceWidth.toFloat(), sourceHeight.toFloat())
  matrix.mapRect(bounds)
  matrix.postTranslate(-bounds.left, -bounds.top)
  matrix.postScale(width / bounds.width(), height / bounds.height())
  return matrix
}
