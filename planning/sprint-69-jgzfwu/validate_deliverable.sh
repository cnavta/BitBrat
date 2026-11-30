#!/usr/bin/env bash
# Sprint 69 Validation Script
# This is a planning/architecture sprint with no code deliverables
# Validation focuses on documentation quality and structure

set -euo pipefail

echo "🔍 Sprint 69 Validation - Event-Driven Tool Lifecycle Architecture"
echo ""

# Validation counters
PASSED=0
FAILED=0
WARNINGS=0

# Helper functions
pass() {
    echo "✅ PASS: $1"
    ((PASSED++))
}

fail() {
    echo "❌ FAIL: $1"
    ((FAILED++))
}

warn() {
    echo "⚠️  WARN: $1"
    ((WARNINGS++))
}

# 1. Required artifacts exist
echo "📁 Checking required artifacts..."
if [ -f "planning/sprint-69-jgzfwu/technical-architecture.md" ]; then
    pass "Technical architecture document exists"
else
    fail "Technical architecture document missing"
fi

if [ -f "planning/sprint-69-jgzfwu/implementation-plan.md" ]; then
    pass "Implementation plan exists"
else
    fail "Implementation plan missing"
fi

if [ -f "planning/sprint-69-jgzfwu/coherence-analysis.md" ]; then
    pass "Coherence analysis exists"
else
    fail "Coherence analysis missing"
fi

if [ -f "planning/sprint-69-jgzfwu/backlog.yaml" ]; then
    pass "Backlog accountability contract exists"
else
    fail "Backlog missing"
fi

echo ""

# 2. Technical Architecture Validation
echo "📐 Validating technical architecture structure..."

if grep -q "tool.registered.v1" planning/sprint-69-jgzfwu/technical-architecture.md; then
    pass "Event schema tool.registered.v1 defined"
else
    fail "Missing tool.registered.v1 event schema"
fi

if grep -q "tool.updated.v1" planning/sprint-69-jgzfwu/technical-architecture.md; then
    pass "Event schema tool.updated.v1 defined"
else
    fail "Missing tool.updated.v1 event schema"
fi

if grep -q "tool.deprecated.v1" planning/sprint-69-jgzfwu/technical-architecture.md; then
    pass "Event schema tool.deprecated.v1 defined"
else
    fail "Missing tool.deprecated.v1 event schema"
fi

if grep -q "IDocumentStore" planning/sprint-69-jgzfwu/technical-architecture.md; then
    pass "DocumentStore interface usage documented"
else
    warn "DocumentStore interface not explicitly mentioned"
fi

echo ""

# 3. Implementation Plan Validation
echo "📋 Validating implementation plan structure..."

if grep -q "Sprint 70" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Sprint 70 (Foundation) defined"
else
    fail "Missing Sprint 70 definition"
fi

if grep -q "Sprint 71" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Sprint 71 (Reliability) defined"
else
    fail "Missing Sprint 71 definition"
fi

if grep -q "Sprint 72" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Sprint 72 (Extensibility) defined"
else
    fail "Missing Sprint 72 definition"
fi

if grep -q "ToolMetricsTracker" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Metrics tracking included in plan"
else
    warn "Metrics tracking not found in implementation plan"
fi

echo ""

# 4. Coherence Analysis Validation
echo "🔗 Validating coherence analysis..."

if grep -q "READY FOR IMPLEMENTATION" planning/sprint-69-jgzfwu/coherence-analysis.md; then
    pass "Coherence analysis shows implementation readiness"
else
    warn "Implementation readiness not explicitly stated"
fi

if grep -q "95% confidence" planning/sprint-69-jgzfwu/coherence-analysis.md; then
    pass "Confidence level documented"
else
    warn "Confidence level not found"
fi

echo ""

# 5. Document Size Validation (ensure not trivial)
echo "📏 Validating documentation depth..."

TECH_ARCH_LINES=$(wc -l < planning/sprint-69-jgzfwu/technical-architecture.md)
if [ "$TECH_ARCH_LINES" -gt 1000 ]; then
    pass "Technical architecture is comprehensive ($TECH_ARCH_LINES lines)"
else
    warn "Technical architecture may be too brief ($TECH_ARCH_LINES lines)"
fi

IMPL_PLAN_LINES=$(wc -l < planning/sprint-69-jgzfwu/implementation-plan.md)
if [ "$IMPL_PLAN_LINES" -gt 500 ]; then
    pass "Implementation plan is detailed ($IMPL_PLAN_LINES lines)"
else
    warn "Implementation plan may be too brief ($IMPL_PLAN_LINES lines)"
fi

echo ""

# 6. Cross-reference validation
echo "🔍 Validating cross-references..."

if grep -q "technical-architecture.md" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Implementation plan references technical architecture"
else
    warn "No cross-reference to technical architecture found"
fi

if grep -q "coherence-analysis.md" planning/sprint-69-jgzfwu/technical-architecture.md || \
   grep -q "coherence-analysis.md" planning/sprint-69-jgzfwu/implementation-plan.md; then
    pass "Documents reference coherence analysis"
else
    warn "No cross-reference to coherence analysis found"
fi

echo ""

# 7. No code changes (planning sprint only)
echo "🚫 Verifying no code changes..."

if git diff --quiet main..HEAD -- src/; then
    pass "No code changes (planning sprint only)"
else
    fail "Unexpected code changes detected in src/"
fi

if git diff --quiet main..HEAD -- tools/; then
    pass "No tool changes (planning sprint only)"
else
    warn "Tool changes detected (unexpected for planning sprint)"
fi

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "📊 Validation Summary"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "✅ Passed:   $PASSED"
echo "❌ Failed:   $FAILED"
echo "⚠️  Warnings: $WARNINGS"
echo ""

if [ "$FAILED" -eq 0 ]; then
    echo "✨ Validation PASSED - Sprint 69 deliverables are complete and ready for review"
    exit 0
else
    echo "⚠️  Validation FAILED - $FAILED critical issues found"
    exit 1
fi
