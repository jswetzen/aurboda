package net.aurboda.widget

import net.aurboda.WidgetGoalProgress
import net.aurboda.formatZoneTime
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.roundToInt

// The web's GoalProgressBar blends the same two colours; keep them in step.
internal const val COLOR_BELOW_MIN_FAR = 0xFFF97316.toInt()
internal const val COLOR_BELOW_MIN_NEAR = 0xFFEAB308.toInt()
internal const val COLOR_MET = 0xFF4CAF50.toInt()
internal const val COLOR_OVER_MAX = 0xFFF44336.toInt()
/** A target goal not there yet. */
internal const val COLOR_ON_THE_WAY = 0xFF2196F3.toInt()

private fun blendColors(from: Int, to: Int, ratio: Double): Int =
    listOf(24, 16, 8, 0).fold(0) { color, shift ->
        val start = (from ushr shift) and 0xFF
        val end = (to ushr shift) and 0xFF
        color or ((start + (end - start) * ratio).roundToInt() shl shift)
    }

fun goalProgressColor(min: Double?, max: Double?, current: Double): Int =
    when {
        max != null && current > max -> COLOR_OVER_MAX
        min != null && current < min ->
            blendColors(
                COLOR_BELOW_MIN_FAR,
                COLOR_BELOW_MIN_NEAR,
                if (min > 0) (current / min).coerceIn(0.0, 1.0) else 0.5,
            )
        else -> COLOR_MET
    }

/** A max goal (no minimum above 0) whose value is still 0: kept, though its bar is empty. */
fun isGoalKeptAtZero(min: Double?, max: Double?, current: Double): Boolean =
    max != null && (min == null || min == 0.0) && current == 0.0

fun formatGoalValue(value: Double, unit: String): String =
    when (unit) {
        "sec", "seconds" -> formatZoneTime(value)
        "count" -> value.toLong().toString()
        "m" -> "${(value / 1000).toInt()} km"
        else -> {
            // Show decimals for small values (trend goals like "0.7 per month")
            val formatted = if (value < 100 && value != value.toLong().toDouble()) {
                "%.1f".format(value)
            } else {
                value.toLong().toString()
            }
            "$formatted $unit"
        }
    }

/** A goal's current value; a target goal's always has one decimal, since it moves in tenths. */
fun goalValueText(goal: WidgetGoalProgress): String =
    when {
        goal.targetStatus == "no_data" -> "–"
        goal.targetValue != null && goal.unit == "percent" -> "%.1f%%".format(goal.current)
        goal.targetValue != null -> "%.1f %s".format(goal.current, goal.unit).trim()
        else -> formatGoalValue(goal.current, goal.unit)
    }

/** How far the bar is filled, in percent: past 100 the rest is the overflow bar, which a target goal never has. */
fun goalBarPercent(goal: WidgetGoalProgress): Double {
    if (goal.targetValue != null) return ((goal.targetProgress ?: 0.0) * 100).coerceIn(0.0, 100.0)
    return (goal.current / (goal.max ?: goal.min ?: 1.0)) * 100
}

fun goalColor(goal: WidgetGoalProgress): Int =
    when {
        goal.targetValue == null -> goalProgressColor(goal.min, goal.max, goal.current)
        goal.targetStatus == "reached" -> COLOR_MET
        else -> COLOR_ON_THE_WAY
    }

private val shortDay = DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH)

private fun dayText(key: String?): String? =
    try {
        key?.let { LocalDate.parse(it).format(shortDay) }
    } catch (e: DateTimeParseException) {
        null
    }

/** When a target goal is projected to arrive, or that it has. */
fun targetHint(goal: WidgetGoalProgress): String {
    if (goal.targetStatus == "reached") return "target reached"
    val earliest = dayText(goal.projectedEarliest) ?: return ""
    val latest = dayText(goal.projectedLatest) ?: return "from $earliest"
    return if (goal.projectedEarliest == goal.projectedLatest) earliest else "$earliest – $latest"
}

/** How much more today needs, rounded up so that doing what it says is enough. */
fun formatNeededAmount(value: Double, unit: String): String =
    when (unit) {
        "sec", "seconds" -> formatZoneTime(ceil(value / 60) * 60)
        "count" -> ceil(value).toLong().toString()
        "m" -> "${ceil(value / 1000).toLong()} km"
        else -> "${ceil(value).toLong()} $unit"
    }

enum class StreakTone { OPEN, ON_TARGET }

/** The row's middle hint: an optional streak part, and the grey "lost tomorrow" or arrival part. */
data class GoalHint(val streak: String?, val tone: StreakTone?, val losing: String)

fun goalHint(goal: WidgetGoalProgress): GoalHint {
    if (goal.targetValue != null) return GoalHint(streak = null, tone = null, losing = targetHint(goal))
    val losing =
        if (goal.losingTomorrow > 0) "(-${formatGoalValue(goal.losingTomorrow, goal.unit)} tomorrow)" else ""
    val days = goal.streakDays ?: return GoalHint(streak = null, tone = null, losing = losing)
    return when (goal.streakState) {
        "open" -> {
            val needed = goal.streakNeededToday
            val amount = if (needed != null && needed > 0) formatNeededAmount(needed, goal.unit) else "today"
            GoalHint(streak = "$amount for day $days", tone = StreakTone.OPEN, losing = "")
        }
        "locked", "on_target" -> GoalHint(streak = "day $days", tone = StreakTone.ON_TARGET, losing = losing)
        else -> GoalHint(streak = null, tone = null, losing = losing)
    }
}
