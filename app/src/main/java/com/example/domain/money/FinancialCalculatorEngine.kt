package com.example.domain.money

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/**
 * MIZAN ERP — Exact Financial Calculator Engine (OD-2026-12-13-04)
 *
 * Strictly adheres to MIZAN financial precision invariants:
 * - ZERO `Float` or `Double` usage anywhere in arithmetic or formatting.
 * - Uses `java.math.BigDecimal` with `RoundingMode.HALF_UP` (HALF_AWAY_FROM_ZERO)
 *   and `MathContext(24, RoundingMode.HALF_UP)` for intermediate division.
 * - Purely computational utility: NEVER posts accounting entries or modifies ledger balances.
 */
enum class CalcOperator(val symbol: String) {
    ADD("+"),
    SUBTRACT("−"),
    MULTIPLY("×"),
    DIVIDE("÷")
}

data class CalculatorState(
    val display: String = "0",
    val expressionPreview: String = "",
    val accumulator: BigDecimal? = null,
    val pendingOp: CalcOperator? = null,
    val clearDisplayOnNextDigit: Boolean = false,
    val errorMessage: String? = null,
    val history: List<String> = emptyList()
)

object FinancialCalculatorEngine {

    private val CALC_MC = MathContext(24, RoundingMode.HALF_UP)
    private const val MAX_DISPLAY_DIGITS = 18

    fun initial(initialValue: String? = null): CalculatorState {
        val cleaned = initialValue?.trim()?.replace(",", "").orEmpty()
        val parsed = runCatching { BigDecimal(cleaned) }.getOrNull()
        return if (parsed != null) {
            CalculatorState(display = normalizeDisplay(parsed))
        } else {
            CalculatorState()
        }
    }

    fun inputDigit(state: CalculatorState, digit: Char): CalculatorState {
        if (digit !in '0'..'9') return state
        if (state.errorMessage != null) {
            return CalculatorState(display = digit.toString(), history = state.history)
        }
        val next = when {
            state.clearDisplayOnNextDigit -> digit.toString()
            state.display == "0" -> digit.toString()
            state.display == "-0" -> "-$digit"
            state.display.count { it.isDigit() } >= MAX_DISPLAY_DIGITS -> state.display
            else -> state.display + digit
        }
        return state.copy(display = next, clearDisplayOnNextDigit = false)
    }

    fun inputDecimalPoint(state: CalculatorState): CalculatorState {
        if (state.errorMessage != null) {
            return CalculatorState(display = "0.", history = state.history)
        }
        if (state.clearDisplayOnNextDigit) {
            return state.copy(display = "0.", clearDisplayOnNextDigit = false)
        }
        if (state.display.contains('.')) return state
        return state.copy(display = state.display + ".")
    }

    fun toggleSign(state: CalculatorState): CalculatorState {
        if (state.errorMessage != null || state.display == "0") return state
        val toggled = if (state.display.startsWith("-")) {
            state.display.removePrefix("-")
        } else {
            "-${state.display}"
        }
        return state.copy(display = toggled)
    }

    fun backspace(state: CalculatorState): CalculatorState {
        if (state.errorMessage != null) return CalculatorState(history = state.history)
        if (state.clearDisplayOnNextDigit) return state
        val trimmed = state.display.dropLast(1)
        val next = if (trimmed.isEmpty() || trimmed == "-") "0" else trimmed
        return state.copy(display = next)
    }

    fun clearAll(state: CalculatorState): CalculatorState {
        return CalculatorState(history = state.history)
    }

    fun applyPercent(state: CalculatorState): CalculatorState {
        if (state.errorMessage != null) return state
        val current = parseDisplay(state.display) ?: return state
        val hundred = BigDecimal("100")
        val computed = if (state.accumulator != null && (state.pendingOp == CalcOperator.ADD || state.pendingOp == CalcOperator.SUBTRACT)) {
            // Standard financial percentage: A + B% => A + (A * B / 100)
            state.accumulator.multiply(current, CALC_MC).divide(hundred, CALC_MC)
        } else {
            current.divide(hundred, CALC_MC)
        }
        return state.copy(
            display = normalizeDisplay(computed),
            clearDisplayOnNextDigit = false
        )
    }

    fun applyOperator(state: CalculatorState, operator: CalcOperator): CalculatorState {
        if (state.errorMessage != null) return state
        val current = parseDisplay(state.display) ?: BigDecimal.ZERO

        if (state.accumulator != null && state.pendingOp != null && !state.clearDisplayOnNextDigit) {
            val evaluated = evaluateBinary(state.accumulator, current, state.pendingOp)
                ?: return state.copy(
                    display = "0",
                    accumulator = null,
                    pendingOp = null,
                    clearDisplayOnNextDigit = true,
                    errorMessage = "لا يمكن القسمة على صفر / Cannot divide by zero"
                )
            val norm = normalizeDisplay(evaluated)
            return state.copy(
                display = norm,
                expressionPreview = "$norm ${operator.symbol}",
                accumulator = evaluated,
                pendingOp = operator,
                clearDisplayOnNextDigit = true
            )
        }

        val base = if (state.accumulator != null && state.clearDisplayOnNextDigit) state.accumulator else current
        val normBase = normalizeDisplay(base)
        return state.copy(
            display = normBase,
            expressionPreview = "$normBase ${operator.symbol}",
            accumulator = base,
            pendingOp = operator,
            clearDisplayOnNextDigit = true
        )
    }

    fun evaluate(state: CalculatorState): CalculatorState {
        if (state.errorMessage != null) return state
        val acc = state.accumulator ?: return state
        val op = state.pendingOp ?: return state
        val rhs = parseDisplay(state.display) ?: BigDecimal.ZERO

        val result = evaluateBinary(acc, rhs, op)
            ?: return state.copy(
                display = "0",
                expressionPreview = "",
                accumulator = null,
                pendingOp = null,
                clearDisplayOnNextDigit = true,
                errorMessage = "لا يمكن القسمة على صفر / Cannot divide by zero"
            )

        val normResult = normalizeDisplay(result)
        val entry = "${normalizeDisplay(acc)} ${op.symbol} ${normalizeDisplay(rhs)} = $normResult"
        val updatedHistory = (listOf(entry) + state.history).take(6)

        return CalculatorState(
            display = normResult,
            expressionPreview = entry,
            accumulator = null,
            pendingOp = null,
            clearDisplayOnNextDigit = true,
            errorMessage = null,
            history = updatedHistory
        )
    }

    /**
     * Rounds the active display value deterministically to the target currency/quantity decimal scale
     * using HALF_UP (HALF_AWAY_FROM_ZERO) before inserting into a numeric ERP input field.
     */
    fun formatForTargetScale(state: CalculatorState, targetScale: Int): String? {
        if (state.errorMessage != null) return null
        val finalState = if (state.accumulator != null && state.pendingOp != null && !state.clearDisplayOnNextDigit) {
            evaluate(state)
        } else {
            state
        }
        if (finalState.errorMessage != null) return null
        val value = parseDisplay(finalState.display) ?: return null
        val safeScale = targetScale.coerceIn(0, 6)
        return value.setScale(safeScale, RoundingMode.HALF_UP).stripTrailingZeros().let {
            if (it.compareTo(BigDecimal.ZERO) == 0) "0" else it.toPlainString()
        }
    }

    private fun evaluateBinary(lhs: BigDecimal, rhs: BigDecimal, op: CalcOperator): BigDecimal? {
        return when (op) {
            CalcOperator.ADD -> lhs.add(rhs, CALC_MC)
            CalcOperator.SUBTRACT -> lhs.subtract(rhs, CALC_MC)
            CalcOperator.MULTIPLY -> lhs.multiply(rhs, CALC_MC)
            CalcOperator.DIVIDE -> {
                if (rhs.compareTo(BigDecimal.ZERO) == 0) return null
                lhs.divide(rhs, 10, RoundingMode.HALF_UP)
            }
        }
    }

    private fun parseDisplay(raw: String): BigDecimal? =
        runCatching { BigDecimal(raw.trim()) }.getOrNull()

    internal fun normalizeDisplay(value: BigDecimal): String {
        if (value.compareTo(BigDecimal.ZERO) == 0) return "0"
        val stripped = value.stripTrailingZeros()
        val plain = stripped.toPlainString()
        return if (plain.length > 22) {
            value.setScale(6, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
        } else {
            plain
        }
    }
}
