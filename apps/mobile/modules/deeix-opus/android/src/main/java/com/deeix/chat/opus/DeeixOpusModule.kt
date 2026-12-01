package com.deeix.chat.opus

import android.media.MediaCodec
import android.media.MediaFormat
import expo.modules.kotlin.jni.NativeArrayBuffer
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.nio.ByteBuffer
import java.nio.ByteOrder

class DeeixOpusModule : Module() {
  private var encoder: OpusEncoder? = null
  private var activeID: String? = null

  override fun definition() = ModuleDefinition {
    Name("DeeixOpus")

    AsyncFunction("open") { id: String ->
      synchronized(this@DeeixOpusModule) {
        closeActiveEncoder()
        encoder = OpusEncoder.open()
        activeID = id
      }
    }

    AsyncFunction("encode") { id: String, pcm: ByteArray ->
      synchronized(this@DeeixOpusModule) {
        if (activeID == id) packPackets(requireNotNull(encoder).write(pcm)) else null
      }
    }

    AsyncFunction("finish") { id: String ->
      synchronized(this@DeeixOpusModule) {
        if (activeID != id) return@synchronized null
        try {
          packPackets(requireNotNull(encoder).finish())
        } finally {
          closeActiveEncoder()
        }
      }
    }

    AsyncFunction("close") { id: String ->
      synchronized(this@DeeixOpusModule) {
        if (activeID == id) closeActiveEncoder()
      }
    }

    OnDestroy {
      synchronized(this@DeeixOpusModule) {
        closeActiveEncoder()
      }
    }
  }

  private fun closeActiveEncoder() {
    val active = encoder
    encoder = null
    activeID = null
    active?.close()
  }
}

private fun packPackets(packets: List<ByteArray>): NativeArrayBuffer? {
  if (packets.isEmpty()) return null
  val output = ByteBuffer.allocateDirect(packets.sumOf { 2 + it.size }).order(ByteOrder.LITTLE_ENDIAN)
  for (packet in packets) {
    output.putShort(packet.size.toShort())
    output.put(packet)
  }
  return NativeArrayBuffer.wrap(output)
}

private class OpusEncoder(private val codec: MediaCodec) {
  private val frame = ByteArray(FRAME_BYTES)
  private var used = 0
  private var pts = 0L
  private val info = MediaCodec.BufferInfo()

  fun write(pcm: ByteArray): List<ByteArray> {
    val packets = mutableListOf<ByteArray>()
    var offset = 0
    while (offset < pcm.size) {
      val count = minOf(FRAME_BYTES - used, pcm.size - offset)
      pcm.copyInto(frame, used, offset, offset + count)
      offset += count
      used += count
      if (used == FRAME_BYTES) {
        enqueue(frame, 0, packets)
        used = 0
        drain(packets)
      }
    }
    return packets
  }

  fun finish(): List<ByteArray> {
    val packets = mutableListOf<ByteArray>()
    if (used > 0) {
      frame.fill(0, used)
      enqueue(frame, 0, packets)
    }
    enqueue(null, MediaCodec.BUFFER_FLAG_END_OF_STREAM, packets)
    repeat(25) {
      if (drain(packets, 20_000L)) return packets
    }
    error("The Opus encoder did not finish")
  }

  fun close() {
    codec.release()
  }

  private fun enqueue(data: ByteArray?, flags: Int, packets: MutableList<ByteArray>) {
    repeat(5) {
      val index = codec.dequeueInputBuffer(20_000L)
      if (index >= 0) {
        val input = requireNotNull(codec.getInputBuffer(index))
        input.clear()
        if (data != null) input.put(data)
        codec.queueInputBuffer(index, 0, data?.size ?: 0, pts, flags)
        if (data != null) pts += FRAME_US
        return
      }
      drain(packets)
    }
    error("The Opus encoder did not accept audio")
  }

  private fun drain(packets: MutableList<ByteArray>, timeoutUs: Long = 0): Boolean {
    while (true) {
      val index = codec.dequeueOutputBuffer(info, timeoutUs)
      if (index == MediaCodec.INFO_TRY_AGAIN_LATER) return false
      if (index < 0) continue
      val flags = info.flags
      try {
        if (info.size > 0 && flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0) {
          val output = requireNotNull(codec.getOutputBuffer(index))
          packets += readPacket(output)
        }
      } finally {
        codec.releaseOutputBuffer(index, false)
      }
      if (flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return true
    }
  }

  private fun readPacket(output: ByteBuffer): ByteArray {
    require(info.size <= 1275) { "Invalid Opus packet size" }
    val packet = ByteArray(info.size)
    output.position(info.offset)
    output.get(packet)
    return packet
  }

  companion object {
    private const val SAMPLE_RATE = 16000
    private const val FRAME_US = 20_000L
    private const val FRAME_BYTES = SAMPLE_RATE / 50 * 2
    private const val OPUS = "audio/opus"

    fun open(): OpusEncoder {
      val codec = try {
        MediaCodec.createByCodecName("c2.android.opus.encoder")
      } catch (_: Exception) {
        MediaCodec.createEncoderByType(OPUS)
      }
      try {
        val format = MediaFormat.createAudioFormat(OPUS, SAMPLE_RATE, 1)
        format.setInteger(MediaFormat.KEY_BIT_RATE, 24_000)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()
        return OpusEncoder(codec)
      } catch (err: Exception) {
        codec.release()
        throw err
      }
    }
  }
}
