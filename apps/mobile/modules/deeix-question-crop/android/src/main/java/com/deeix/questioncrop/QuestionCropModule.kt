package com.deeix.questioncrop

import android.content.Context
import android.net.Uri
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

data class QuestionCropPage(
  @Field val uri: String = "",
  @Field val regions: List<List<Double>> = emptyList()
) : Record

private val operationId = Regex("[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")
private const val CACHE_DIRECTORY = "deeix-question-crop"
private const val CACHE_LIFETIME = 24 * 60 * 60 * 1000L

class QuestionCropModule : Module() {
  private val jobs = ConcurrentHashMap<String, AtomicBoolean>()
  private val compositionWorker = Semaphore(1)
  private val proposalWorker = Semaphore(1)
  private val cachePruned = AtomicBoolean(false)
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext
  private val cache: File
    get() = File(context.cacheDir, CACHE_DIRECTORY)

  override fun definition() = ModuleDefinition {
    Name("DeeixQuestionCrop")

    OnDestroy { jobs.values.forEach { it.set(true) } }

    Function("begin") { id: String ->
      require(operationId.matches(id))
      check(jobs.putIfAbsent(id, AtomicBoolean(false)) == null)
    }

    AsyncFunction("compose") Coroutine { id: String, pages: List<QuestionCropPage>, maxBytes: Int ->
      val output = File(cache, "$id.jpg")
      try {
        runJob(id, compositionWorker) { renderer ->
          val (width, height) = renderer.render(pages, output, maxBytes)
          mapOf("uri" to Uri.fromFile(output).toString(), "width" to width, "height" to height, "size" to output.length())
        }
      } catch (failure: Throwable) {
        output.delete()
        throw failure
      }
    }

    AsyncFunction("propose") Coroutine { id: String, uri: String ->
      runJob(id, proposalWorker) { renderer -> renderer.propose(Uri.parse(uri)) }
    }

    Function("cancel") { id: String -> jobs[id]?.set(true) }
    Function("discard") { id: String ->
      require(operationId.matches(id))
      jobs.remove(id)?.set(true)
      appContext.reactContext?.let { File(File(it.cacheDir, CACHE_DIRECTORY), "$id.jpg").delete() }
      Unit
    }
  }

  private suspend fun <T> runJob(id: String, worker: Semaphore, work: (QuestionCropRenderer) -> T): T {
    val cancelled = checkNotNull(jobs[id])
    try {
      return withContext(Dispatchers.IO) {
        val scope = currentCoroutineContext()
        val checkpoint = {
          check(!cancelled.get()) { "图片裁切已取消。" }
          scope.ensureActive()
        }
        worker.withPermit {
          checkpoint()
          val directory = cache
          if (!directory.isDirectory) directory.mkdirs()
          check(directory.isDirectory) { "无法创建题目图片缓存。" }
          if (cachePruned.compareAndSet(false, true)) {
            val oldest = System.currentTimeMillis() - CACHE_LIFETIME
            directory.listFiles()?.filter { it.lastModified() < oldest }?.forEach { it.delete() }
          }
          val result = work(QuestionCropRenderer(context, directory, checkpoint))
          checkpoint()
          result
        }
      }
    } finally {
      jobs.remove(id, cancelled)
    }
  }
}
