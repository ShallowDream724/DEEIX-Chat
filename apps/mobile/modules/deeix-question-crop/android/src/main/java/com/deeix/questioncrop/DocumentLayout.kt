package com.deeix.questioncrop

import android.graphics.Bitmap
import android.graphics.Rect
import kotlin.math.abs

private const val MAX_PROPOSALS = 8

internal fun proposeDocumentRegions(bitmap: Bitmap, checkpoint: () -> Unit): List<List<Double>> {
  val width = bitmap.width
  val height = bitmap.height
  if (width < 100 || height < 100) return emptyList()

  val marginX = maxOf(2, width / 50)
  val marginY = maxOf(2, height / 50)
  val frame = Rect(marginX, marginY, width - marginX, height - marginY)
  val pixels = IntArray(width * height)
  bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
  var lightPixels = 0
  for (index in pixels.indices) {
    val color = pixels[index]
    val value = (((color shr 16) and 255) * 77 + ((color shr 8) and 255) * 150 + (color and 255) * 29) shr 8
    pixels[index] = value
    if (value >= 160) lightPixels++
  }
  if (lightPixels < pixels.size * 0.65) return emptyList()

  val stride = width + 1
  val luminance = IntegralImage(stride, height)
  for (y in 0 until height) {
    luminance.setRow(y, width) { x -> pixels[y * width + x] }
  }
  val ink = IntegralImage(stride, height)
  val radius = (minOf(width, height) / 34).coerceIn(4, 12)
  for (y in 0 until height) {
    if (y % 24 == 0) checkpoint()
    val top = maxOf(0, y - radius)
    val bottom = minOf(height, y + radius + 1)
    ink.setRow(y, width) { x ->
      val value = pixels[y * width + x]
      if (value >= 207) 0 else {
        val left = maxOf(0, x - radius)
        val right = minOf(width, x + radius + 1)
        val area = (right - left) * (bottom - top)
        val contrast = luminance.sum(left, top, right, bottom) - value * area
        if (contrast >= 18 * area) 1 else 0
      }
    }
  }

  val density = ink.sum(frame).toDouble() / (frame.width() * frame.height())
  if (density !in 0.004..0.24) return emptyList()
  val columns = splitColumns(frame, ink)
  val regions = columns.flatMap { findBlocks(it, ink) }
  if (regions.size !in 1..MAX_PROPOSALS) return emptyList()
  if (columns.any { column -> regions.none { it.left >= column.left && it.right <= column.right } }) return emptyList()
  if (regions.size == 1) {
    val region = regions.single()
    if (region.height() > height * 0.74 || region.width() * region.height() > width * height * 0.62) return emptyList()
  }
  return regions.map { region ->
    listOf(
      (region.top - maxOf(2, height / 110)).coerceAtLeast(0) * GRID_SIZE / height,
      (region.left - maxOf(4, width / 65)).coerceAtLeast(0) * GRID_SIZE / width,
      (region.bottom + maxOf(2, height / 110)).coerceAtMost(height) * GRID_SIZE / height,
      (region.right + maxOf(2, width / 100)).coerceAtMost(width) * GRID_SIZE / width
    )
  }
}

private fun splitColumns(frame: Rect, ink: IntegralImage): List<Rect> {
  val width = frame.width()
  val trim = frame.height() / 9
  val top = frame.top + trim
  val bottom = frame.bottom - trim
  val searchStart = frame.left + width / 3
  val searchEnd = frame.right - width / 3
  val gutters = activeRuns(searchStart, searchEnd) { x ->
    ink.sum(x, top, x + 1, bottom) <= maxOf(1, (bottom - top) / 90)
  }.filter { it.last - it.first + 1 >= maxOf(7, width / 18) }

  val gutter = gutters.maxByOrNull { range ->
    (range.last - range.first + 1) * 2 - abs(range.first + range.last - frame.left - frame.right)
  } ?: return listOf(frame)
  val left = Rect(frame.left, frame.top, gutter.first, frame.bottom)
  val right = Rect(gutter.last + 1, frame.top, frame.right, frame.bottom)
  val leftInk = ink.sum(left.left, top, left.right, bottom)
  val rightInk = ink.sum(right.left, top, right.right, bottom)
  if (minOf(leftInk, rightInk) * 3 < maxOf(leftInk, rightInk)) return listOf(frame)

  var overlapping = 0
  var occupied = 0
  for (y in top until bottom) {
    val start = maxOf(top, y - 2)
    val end = minOf(bottom, y + 3)
    val leftActive = ink.sum(left.left, start, left.right, end) >= 6
    val rightActive = ink.sum(right.left, start, right.right, end) >= 6
    if (leftActive || rightActive) occupied++
    if (leftActive && rightActive) overlapping++
  }
  return if (occupied >= (bottom - top) / 8 && overlapping * 5 >= occupied) listOf(left, right) else listOf(frame)
}

private fun findBlocks(column: Rect, ink: IntegralImage): List<Rect> {
  val minRowInk = maxOf(3, column.width() / 70)
  val lines = mutableListOf<IntRange>()
  for (run in activeRuns(column.top, column.bottom) { y ->
    ink.sum(column.left, y, column.right, y + 1) >= minRowInk
  }) {
    val previous = lines.lastOrNull()
    if (previous != null && run.first - previous.last <= 3) lines[lines.lastIndex] = previous.first..run.last
    else lines.add(run)
  }
  if (lines.isEmpty()) return emptyList()

  val typicalHeight = lines.map { it.last - it.first + 1 }.sorted()[lines.size / 2]
  val gaps = lines.zipWithNext { upper, lower -> lower.first - upper.last - 1 }.sorted()
  val typicalGap = gaps.getOrNull(gaps.size / 2) ?: 0
  val gap = maxOf(7, column.height() / 46, minOf(18, typicalHeight * 2), minOf(17, typicalGap * 2 + 2))
  val groups = mutableListOf<MutableList<IntRange>>()
  for (line in lines) {
    val previous = groups.lastOrNull()
    if (previous != null && line.first - previous.last().last - 1 < gap) previous.add(line)
    else groups.add(mutableListOf(line))
  }

  // An isolated line or a figure close to a text block usually belongs with it.
  var index = 0
  while (index < groups.size && groups.size > 1) {
    val group = groups[index]
    if (group.size != 1) {
      index++
      continue
    }
    val before = groups.getOrNull(index - 1)
    val after = groups.getOrNull(index + 1)
    val precedingGap = before?.let { group.first().first - it.last().last - 1 } ?: Int.MAX_VALUE
    val followingGap = after?.let { it.first().first - group.last().last - 1 } ?: Int.MAX_VALUE
    val near = gap + maxOf(4, column.height() / 65)
    when {
      before != null && precedingGap <= followingGap && precedingGap <= near -> {
        before.addAll(group)
        groups.removeAt(index)
      }
      after != null && followingGap <= near -> {
        after.addAll(0, group)
        groups.removeAt(index)
      }
      else -> index++
    }
  }

  return groups.mapNotNull { group ->
    val top = group.first().first
    val bottom = group.last().last + 1
    val minimumHeight = if (group.size < 2) maxOf(14, column.height() / 22) else maxOf(9, column.height() / 32)
    if (bottom - top < minimumHeight) return@mapNotNull null
    val runs = activeRuns(column.left, column.right) { x -> ink.sum(x, top, x + 1, bottom) >= 2 }
    val left = runs.firstOrNull()?.first ?: return@mapNotNull null
    val right = runs.last().last + 1
    if (right - left < column.width() / 8) null else Rect(left, top, right, bottom)
  }
}

private inline fun activeRuns(start: Int, end: Int, active: (Int) -> Boolean): List<IntRange> {
  val runs = mutableListOf<IntRange>()
  var beginning = -1
  for (value in start until end) {
    if (active(value)) {
      if (beginning < 0) beginning = value
    } else if (beginning >= 0) {
      runs.add(beginning until value)
      beginning = -1
    }
  }
  if (beginning >= 0) runs.add(beginning until end)
  return runs
}

private class IntegralImage(private val stride: Int, height: Int) {
  private val values = IntArray(stride * (height + 1))

  inline fun setRow(y: Int, width: Int, value: (Int) -> Int) {
    var row = 0
    for (x in 0 until width) {
      row += value(x)
      values[(y + 1) * stride + x + 1] = row + values[y * stride + x + 1]
    }
  }

  fun sum(rect: Rect) = sum(rect.left, rect.top, rect.right, rect.bottom)

  fun sum(left: Int, top: Int, right: Int, bottom: Int): Int =
    values[bottom * stride + right] - values[top * stride + right] - values[bottom * stride + left] + values[top * stride + left]
}
