package com.deeix.imageinput

import java.io.Closeable
import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder

internal enum class Format(val mimeType: String) {
  JPEG("image/jpeg"), PNG("image/png"), WEBP("image/webp"), GIF("image/gif")
}

internal data class ImageMetadata(
  val format: Format,
  var width: Int = 0,
  var height: Int = 0,
  var precision: Int = 8,
  var orientation: Int = 1,
  var animated: Boolean = false,
  var color: ColorEncoding = ColorEncoding.SRGB,
  var confirmedSdr: Boolean = false,
  var primaryEnd: Long = 0,
  val stripRanges: MutableList<Pair<Long, Long>> = mutableListOf()
)

internal enum class ColorEncoding { SRGB, PROFILE, DISPLAY_P3, UNSUPPORTED }

internal fun identifyImage(header: ByteArray): Format? = when {
  header.size >= 2 && header[0] == 0xff.toByte() && header[1] == 0xd8.toByte() -> Format.JPEG
  header.startsWithBytes(byteArrayOf(0x89.toByte(), 80, 78, 71, 13, 10, 26, 10)) -> Format.PNG
  header.size >= 12 && header.ascii(0, 4) == "RIFF" && header.ascii(8, 4) == "WEBP" -> Format.WEBP
  header.size >= 6 && header.ascii(0, 6) in setOf("GIF87a", "GIF89a") -> Format.GIF
  else -> null
}

private fun ByteArray.ascii(start: Int, size: Int) = String(this, start, size, Charsets.US_ASCII)
private fun ByteArray.startsWithBytes(prefix: ByteArray) = size >= prefix.size &&
  prefix.indices.all { this[it] == prefix[it] }
private fun ByteArray.startsWithText(prefix: String) = startsWithBytes(prefix.toByteArray(Charsets.US_ASCII))

private fun invalid(): Nothing = throw IllegalArgumentException("图片不完整或格式损坏。")

private class ContainerReader(private val file: File, private val checkpoint: () -> Unit) : Closeable {
  private val input = DataInputStream(file.inputStream().buffered(64 * 1024))
  val size = file.length()
  var at: Long = 0
    private set

  fun byte(): Int {
    val value = input.read()
    if (value < 0) invalid()
    at++
    if (at and 0xffffL == 0L) checkpoint()
    return value
  }

  fun be16() = byte() shl 8 or byte()
  fun le16() = byte() or (byte() shl 8)
  fun be32() = (be16().toLong() shl 16) or be16().toLong()
  fun le32() = le16().toLong() or (le16().toLong() shl 16)
  fun bytes(count: Int): ByteArray {
    range(count.toLong())
    val out = ByteArray(count)
    input.readFully(out)
    at += count
    return out
  }

  fun text(count: Int) = bytes(count).ascii(0, count)
  fun peek(): Int {
    input.mark(1)
    val value = input.read()
    input.reset()
    return value
  }
  fun range(count: Long) {
    if (count < 0 || count > size - at) invalid()
  }

  fun skip(count: Long) {
    range(count)
    var remaining = count
    while (remaining > 0) {
      val skipped = input.skip(remaining)
      if (skipped > 0) {
        at += skipped
        remaining -= skipped
      } else {
        byte()
        remaining--
      }
    }
  }

  fun positioned(offset: Long, block: () -> Unit) {
    if (offset < at) invalid()
    skip(offset - at)
    checkpoint()
    block()
  }

  fun openAt(offset: Long, block: (ContainerReader) -> Unit) {
    ContainerReader(file, checkpoint).use { other -> other.positioned(offset) { block(other) } }
  }

  override fun close() = input.close()
}

internal fun inspectContainer(file: File, format: Format, checkpoint: () -> Unit): ImageMetadata {
  val metadata = ImageMetadata(format)
  ContainerReader(file, checkpoint).use { reader ->
    when (format) {
      Format.JPEG -> inspectJpeg(reader, metadata)
      Format.PNG -> inspectPng(reader, metadata)
      Format.WEBP -> inspectWebp(reader, metadata)
      Format.GIF -> inspectGif(reader, metadata)
    }
  }
  if (metadata.width <= 0 || metadata.height <= 0) invalid()
  if (metadata.precision > 8 && (format != Format.PNG || metadata.color != ColorEncoding.SRGB && !metadata.confirmedSdr)) {
    metadata.color = ColorEncoding.UNSUPPORTED
  }
  return metadata
}

// EXIF is optional. Accept only TIFF SHORT with a single orientation in 1–8.
private fun exifOrientation(bytes: ByteArray): Int {
  val start = if (bytes.startsWithText("Exif\u0000\u0000")) 6 else 0
  if (bytes.size - start < 8) return 1
  val order = when (bytes.ascii(start, 2)) {
    "II" -> ByteOrder.LITTLE_ENDIAN
    "MM" -> ByteOrder.BIG_ENDIAN
    else -> return 1
  }
  val buf = ByteBuffer.wrap(bytes, start, bytes.size - start).slice().order(order)
  fun uint16(offset: Int) = buf.getShort(offset).toInt() and 0xffff
  if (uint16(2) != 42) return 1
  val offset = buf.getInt(4)
  if (offset < 8 || offset > buf.limit() - 2) return 1
  val count = uint16(offset)
  if (count > (buf.limit() - offset - 2) / 12) return 1
  for (index in 0 until count) {
    val entry = offset + 2 + index * 12
    if (uint16(entry) != 0x112) continue
    if (uint16(entry + 2) != 3 || buf.getInt(entry + 4) != 1) return 1
    return uint16(entry + 8).takeIf { it in 1..8 } ?: 1
  }
  return 1
}

private fun inspectPng(input: ContainerReader, metadata: ImageMetadata) {
  input.skip(8)
  var pixels = false
  var priority = 0
  fun setColor(rank: Int, color: ColorEncoding, sdr: Boolean = false) {
    if (rank < priority) return
    priority = rank
    metadata.color = color
    metadata.confirmedSdr = sdr
  }
  while (input.at < input.size) {
    val first = input.at == 8L
    val length = input.be32()
    val type = input.text(4)
    input.range(length + 4)
    val end = input.at + length + 4
    if (first && type != "IHDR") invalid()
    when (type) {
      "IHDR" -> {
        if (!first || length != 13L) invalid()
        metadata.width = input.be32().toInt()
        metadata.height = input.be32().toInt()
        metadata.precision = input.byte()
        val allowed = when (input.byte()) {
          0 -> setOf(1, 2, 4, 8, 16)
          3 -> setOf(1, 2, 4, 8)
          2, 4, 6 -> setOf(8, 16)
          else -> invalid()
        }
        if (metadata.precision !in allowed || input.byte() != 0 || input.byte() != 0 || input.byte() > 1) invalid()
      }
      "acTL" -> {
        if (length != 8L || input.be32() == 0L) invalid()
        metadata.animated = true
      }
      "iCCP" -> setColor(50, ColorEncoding.PROFILE)
      "sRGB" -> {
        if (length != 1L || input.byte() > 3) invalid()
        setColor(80, ColorEncoding.SRGB, true)
      }
      "cICP" -> {
        if (length != 4L) invalid()
        val primaries = input.byte()
        val transfer = input.byte()
        val matrix = input.byte()
        val range = input.byte()
        val sdr = primaries in setOf(1, 12) && transfer == 13 && matrix == 0 && range == 1
        setColor(100, if (!sdr) ColorEncoding.UNSUPPORTED else if (primaries == 1) ColorEncoding.SRGB else ColorEncoding.DISPLAY_P3, sdr)
      }
      "gAMA" -> {
        if (length != 4L) invalid()
        val gamma = input.be32()
        if (gamma == 0L) invalid()
        if (gamma != 45455L) setColor(30, ColorEncoding.PROFILE)
      }
      "cHRM" -> setColor(30, ColorEncoding.PROFILE)
      "eXIf" -> if (length <= 256 * 1024L) metadata.orientation = exifOrientation(input.bytes(length.toInt()))
      "IDAT" -> pixels = true
      "IEND" -> {
        if (length != 0L || end != input.size || !pixels) invalid()
        return
      }
    }
    input.positioned(end) {}
  }
  invalid()
}

private fun inspectWebp(input: ContainerReader, metadata: ImageMetadata) {
  input.skip(4)
  if (input.le32() + 8 != input.size) invalid()
  input.skip(4)
  var pixels = false
  while (input.at < input.size) {
    val type = input.text(4)
    val size = input.le32()
    input.range(size + (size and 1L))
    val end = input.at + size + (size and 1L)
    when (type) {
      "VP8X" -> {
        if (size != 10L) invalid()
        metadata.animated = metadata.animated || (input.byte() and 2 != 0)
        input.skip(3)
        metadata.width = 1 + input.le16() + (input.byte() shl 16)
        metadata.height = 1 + input.le16() + (input.byte() shl 16)
      }
      "VP8 " -> {
        if (size < 10) invalid()
        input.skip(3)
        if (input.byte() != 0x9d || input.byte() != 1 || input.byte() != 0x2a) invalid()
        if (metadata.width == 0) {
          metadata.width = input.le16() and 0x3fff
          metadata.height = input.le16() and 0x3fff
        }
        pixels = true
      }
      "VP8L" -> {
        if (size < 5 || input.byte() != 0x2f) invalid()
        val bits = input.le32().toInt()
        if (metadata.width == 0) {
          metadata.width = 1 + (bits and 0x3fff)
          metadata.height = 1 + ((bits ushr 14) and 0x3fff)
        }
        pixels = true
      }
      "EXIF" -> if (size <= 256 * 1024L) metadata.orientation = exifOrientation(input.bytes(size.toInt()))
      "ICCP" -> metadata.color = ColorEncoding.PROFILE
      "ANIM", "ANMF" -> {
        metadata.animated = true
        pixels = true
      }
    }
    input.positioned(end) {}
  }
  if (!pixels) invalid()
}

private fun inspectGif(input: ContainerReader, metadata: ImageMetadata) {
  fun skipPalette(flags: Int) {
    if (flags and 0x80 != 0) input.skip(3L shl ((flags and 7) + 1))
  }
  input.skip(6)
  metadata.width = input.le16()
  metadata.height = input.le16()
  val flags = input.byte()
  input.skip(2)
  skipPalette(flags)
  var frames = 0
  while (input.at < input.size) {
    when (input.byte()) {
      0x3b -> {
        if (frames == 0) invalid()
        metadata.animated = frames > 1
        return
      }
      0x2c -> {
        input.skip(8)
        skipPalette(input.byte())
        if (input.byte() !in 2..8) invalid()
        frames++
      }
      0x21 -> input.skip(1)
      else -> invalid()
    }
    while (true) {
      val length = input.byte()
      if (length == 0) break
      input.skip(length.toLong())
    }
  }
  invalid()
}

private enum class Rendition { SDR, HDR, UNKNOWN }

private class JpegFacts {
  var mpf = false
  var gainmap = false
  val renditions = mutableSetOf<Rendition>()
  val icc = mutableListOf<ByteArray>()
  val mpImages = mutableListOf<Long>()

  fun record(packet: String) {
    if (packet.contains("http://ns.apple.com/HDRGainMap/1.0/") &&
      packet.contains("urn:com:apple:photo:2020:aux:hdrgainmap")) {
      gainmap = true
      renditions.add(Rendition.SDR)
    }
    if (packet.contains("http://ns.google.com/photos/1.0/container/") && packet.contains("GainMap")) gainmap = true
    val namespace = Regex("""\bxmlns:([\w.-]+)\s*=\s*["']http://ns\.adobe\.com/hdr-gain-map/1\.0/["']""")
      .find(packet)?.groupValues?.get(1) ?: return
    gainmap = true
    val prefix = Regex.escape(namespace)
    fun values(name: String): List<String> {
      val property = "$prefix:$name"
      return Regex("""\s$property\s*=\s*["']([^"']*)["']|<$property\s*>([^<]*)</$property\s*>""")
        .findAll(packet).map { (it.groups[1]?.value ?: it.groups[2]?.value.orEmpty()).trim() }.toList()
    }
    val versions = values("Version")
    val bases = values("BaseRenditionIsHDR").map { it.lowercase() }
    when {
      Regex("(?i)<!DOCTYPE|<!ENTITY").containsMatchIn(packet) -> renditions.add(Rendition.UNKNOWN)
      "true" in bases -> renditions.add(Rendition.HDR)
      versions.any { it != "1.0" } || bases.any { it != "false" } -> renditions.add(Rendition.UNKNOWN)
      versions.isNotEmpty() -> renditions.add(Rendition.SDR)
    }
  }
}

private const val ICC_SIGNATURE = "ICC_PROFILE\u0000"
private const val ISO_SIGNATURE = "urn:iso:std:iso:ts:21496:-1\u0000"
private const val XMP_SIGNATURE = "http://ns.adobe.com/xap/1.0/\u0000"
private const val EXTENDED_XMP_SIGNATURE = "http://ns.adobe.com/xmp/extension/\u0000"

/** MP Entry file offsets are relative to the TIFF header following MPF. */
private fun jpegAuxiliaryOffsets(payload: ByteArray, payloadStart: Long): List<Long> {
  if (payload.size < 12) return emptyList()
  val order = when (payload.ascii(4, 2)) {
    "II" -> ByteOrder.LITTLE_ENDIAN
    "MM" -> ByteOrder.BIG_ENDIAN
    else -> return emptyList()
  }
  val buffer = ByteBuffer.wrap(payload, 4, payload.size - 4).slice().order(order)
  fun uint16(at: Int) = buffer.getShort(at).toInt() and 0xffff
  val ifd = buffer.getInt(4)
  if (uint16(2) != 42 || ifd < 8 || ifd > buffer.limit() - 2) return emptyList()
  val entries = uint16(ifd)
  if (entries > (buffer.limit() - ifd - 2) / 12) return emptyList()
  for (index in 0 until entries) {
    val tag = ifd + 2 + index * 12
    if (uint16(tag) != 0xb002 || uint16(tag + 2) != 7) continue
    val length = buffer.getInt(tag + 4)
    val offset = buffer.getInt(tag + 8)
    if (length !in 32..4096 || length % 16 != 0 || offset < 8 || offset > buffer.limit() - length) return emptyList()
    return (offset + 16 until offset + length step 16).map { entry ->
      val imageOffset = buffer.getInt(entry + 8).toLong() and 0xffffffffL
      payloadStart + 4 + imageOffset
    }
  }
  return emptyList()
}

private fun isoRendition(payload: ByteArray, primary: Boolean): Rendition? {
  val start = ISO_SIGNATURE.length
  val length = payload.size - start
  if (length < 4 || payload[start] != 0.toByte() || payload[start + 1] != 0.toByte()) return Rendition.UNKNOWN
  if (primary && length == 4) return null
  if (length < 5) return Rendition.UNKNOWN
  val flags = payload[start + 4].toInt() and 0xff
  val shared = flags and 8 != 0
  val channels = if (flags and 0x80 != 0) 3 else 1
  if (length < 5 + (if (shared) 12 + 20 * channels else 16 + 40 * channels)) return Rendition.UNKNOWN
  val buffer = ByteBuffer.wrap(payload)
  fun uint(offset: Int) = buffer.getInt(start + offset).toLong() and 0xffffffffL
  val baseDenominator = uint(if (shared) 5 else 9)
  val alternateDenominator = if (shared) baseDenominator else uint(17)
  if (baseDenominator == 0L || alternateDenominator == 0L) return Rendition.UNKNOWN
  val base = uint(if (shared) 9 else 5).toDouble() / baseDenominator
  val alternative = uint(13).toDouble() / alternateDenominator
  return when {
    flags and 4 != 0 || base > alternative -> Rendition.HDR
    base < alternative -> Rendition.SDR
    else -> Rendition.UNKNOWN
  }
}

private fun iccHasHdrTransfer(segments: List<ByteArray>): Boolean {
  if (segments.size > 255 || segments.sumOf { it.size } > 1024 * 1024) return true
  val sorted = arrayOfNulls<ByteArray>(segments.size)
  for (segment in segments) {
    if (segment.size < ICC_SIGNATURE.length + 2) return false
    val index = (segment[ICC_SIGNATURE.length].toInt() and 0xff) - 1
    if (index !in sorted.indices || sorted[index] != null ||
      (segment[ICC_SIGNATURE.length + 1].toInt() and 0xff) != segments.size) return false
    sorted[index] = segment
  }
  val size = segments.sumOf { it.size - ICC_SIGNATURE.length - 2 }
  val buffer = ByteBuffer.allocate(size)
  sorted.forEach { segment ->
    val bytes = segment ?: return false
    buffer.put(bytes, ICC_SIGNATURE.length + 2, bytes.size - ICC_SIGNATURE.length - 2)
  }
  val bytes = buffer.array()
  if (size < 132 || bytes.ascii(36, 4) != "acsp") return false
  val limit = buffer.getInt(0)
  val count = buffer.getInt(128)
  if (limit !in 132..size || count !in 0..(limit - 132) / 12) return false
  for (index in 0 until count) {
    val entry = 132 + index * 12
    if (bytes.ascii(entry, 4) != "cicp") continue
    val offset = buffer.getInt(entry + 4)
    val length = buffer.getInt(entry + 8)
    if (offset >= 0 && length >= 12 && offset <= limit - length && bytes.ascii(offset, 4) == "cicp") {
      return bytes[offset + 9].toInt() in setOf(16, 18)
    }
  }
  return false
}

private fun scanJpeg(input: ContainerReader, facts: JpegFacts, metadata: ImageMetadata?): Long {
  if (input.byte() != 0xff || input.byte() != 0xd8) invalid()
  var entropy = false
  var sawScan = false
  var segments = 0
  while (input.at < input.size) {
    var start = input.at
    var marker = input.byte()
    if (entropy) {
      while (marker != 0xff) {
        start = input.at
        marker = input.byte()
      }
    }
    if (marker != 0xff) invalid()
    do { marker = input.byte() } while (marker == 0xff)
    if (entropy && (marker == 0 || marker in 0xd0..0xd7)) continue
    if (marker == 0xd9) return if (sawScan) input.at else invalid()
    if (marker == 0xd8 || marker == 0 || ++segments > 65536) invalid()
    val length = input.be16() - 2
    input.range(length.toLong())
    val end = input.at + length
    when {
      metadata != null && marker in 0xc0..0xc2 -> {
        if (length < 6 || metadata.width != 0) invalid()
        metadata.precision = input.byte()
        metadata.height = input.be16()
        metadata.width = input.be16()
        if (input.byte() !in setOf(1, 3)) metadata.color = ColorEncoding.UNSUPPORTED
      }
      metadata != null && marker in 0xc0..0xcf && marker !in setOf(0xc4, 0xc8, 0xcc) ->
        metadata.color = ColorEncoding.UNSUPPORTED
      marker == 0xe1 || marker == 0xe2 -> {
        val payload = input.bytes(length)
        when {
          marker == 0xe1 && metadata != null && payload.startsWithText("Exif\u0000\u0000") ->
            metadata.orientation = exifOrientation(payload)
          marker == 0xe1 && (payload.startsWithText(XMP_SIGNATURE) || payload.startsWithText(EXTENDED_XMP_SIGNATURE)) -> {
            val offset = if (payload.startsWithText(XMP_SIGNATURE)) XMP_SIGNATURE.length else EXTENDED_XMP_SIGNATURE.length + 40
            if (offset <= payload.size) facts.record(String(payload, offset, payload.size - offset, Charsets.UTF_8))
            metadata?.stripRanges?.add(start to end)
          }
          marker == 0xe2 && metadata != null && payload.startsWithText(ICC_SIGNATURE) -> facts.icc.add(payload)
          marker == 0xe2 && metadata != null && payload.startsWithText("MPF\u0000") -> {
            facts.mpf = true
            facts.mpImages.addAll(jpegAuxiliaryOffsets(payload, end - length))
            metadata.stripRanges.add(start to end)
          }
          marker == 0xe2 && payload.startsWithText(ISO_SIGNATURE) -> {
            facts.gainmap = true
            isoRendition(payload, metadata != null)?.let(facts.renditions::add)
            metadata?.stripRanges?.add(start to end)
          }
        }
      }
    }
    input.positioned(end) {}
    entropy = marker == 0xda
    sawScan = sawScan || entropy
  }
  invalid()
}

private fun inspectJpeg(input: ContainerReader, metadata: ImageMetadata) {
  val facts = JpegFacts()
  val primaryEnd = scanJpeg(input, facts, metadata)
  if (facts.icc.isNotEmpty() && metadata.color != ColorEncoding.UNSUPPORTED) {
    metadata.color = if (iccHasHdrTransfer(facts.icc)) ColorEncoding.UNSUPPORTED else ColorEncoding.PROFILE
  }
  if (facts.mpf || facts.gainmap) {
    val examined = mutableSetOf<Long>()
    for (offset in facts.mpImages.asSequence().distinct().filter { it >= primaryEnd && it < input.size }.take(256)) {
      try {
        input.openAt(offset) { scanJpeg(it, facts, null) }
        examined.add(offset)
      } catch (_: IllegalArgumentException) {}
    }
    // Also support consecutive images and zero-padded auxiliaries. Some
    // camera exports do not carry a reliable MPF index.
    for (index in 0 until 256) {
      while (input.peek() == 0) input.byte()
      if (input.peek() != 0xff) break
      if (input.at in examined) break
      try { scanJpeg(input, facts, null) } catch (_: IllegalArgumentException) { break }
    }
  }
  if (Rendition.HDR in facts.renditions || Rendition.UNKNOWN in facts.renditions ||
    facts.gainmap && Rendition.SDR !in facts.renditions) metadata.color = ColorEncoding.UNSUPPORTED

  if (facts.mpf || facts.gainmap || primaryEnd != input.size) metadata.primaryEnd = primaryEnd
  else metadata.stripRanges.clear()
}
