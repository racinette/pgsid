package pg_catalog

import (
	checkruntime "example.com/pgsid-fixture/generated/go/pgsid/checkrust/checkruntime"
	langruntime "example.com/pgsid-fixture/generated/go/pgsid/checkrust/langruntime"
)

func Int84gtP7f5(left checkruntime.Int8Value, right checkruntime.Int4Value) checkruntime.BoolValue {
	unresolvedFlavor := 0
	if left.Kind == checkruntime.Int8ValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if right.Kind == checkruntime.Int4ValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if left.Kind == checkruntime.Int8ValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if right.Kind == checkruntime.Int4ValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if left.Kind == checkruntime.Int8ValueError {
		error := left.Error
		return checkruntime.BoolValue{Kind: checkruntime.BoolValueError, Error: error}
	}
	if right.Kind == checkruntime.Int4ValueError {
		error := right.Error
		return checkruntime.BoolValue{Kind: checkruntime.BoolValueError, Error: error}
	}
	if left == (checkruntime.Int8Value{Kind: checkruntime.Int8ValueNull}) || right == (checkruntime.Int4Value{Kind: checkruntime.Int4ValueNull}) {
		return checkruntime.BoolValue{Kind: checkruntime.BoolValueNull}
	}
	conditionFlavor3634 := unresolvedFlavor
	if left.Kind == checkruntime.Int8ValueUnknown {
		if conditionFlavor3634 < 1 {
			conditionFlavor3634 = langruntime.CheckedI32(1)
		}
	}
	if left.Kind == checkruntime.Int8ValueUnimplemented {
		conditionFlavor3634 = langruntime.CheckedI32(2)
	}
	if right.Kind == checkruntime.Int4ValueUnknown {
		if conditionFlavor3634 < 1 {
			conditionFlavor3634 = langruntime.CheckedI32(1)
		}
	}
	if right.Kind == checkruntime.Int4ValueUnimplemented {
		conditionFlavor3634 = langruntime.CheckedI32(2)
	}
	if (left == (checkruntime.Int8Value{Kind: checkruntime.Int8ValueUnknown}) || left == (checkruntime.Int8Value{Kind: checkruntime.Int8ValueUnimplemented})) || (right == (checkruntime.Int4Value{Kind: checkruntime.Int4ValueUnknown}) || right == (checkruntime.Int4Value{Kind: checkruntime.Int4ValueUnimplemented})) {
		return checkruntime.BoolUnresolved(conditionFlavor3634)
	}
	if left.Kind == checkruntime.Int8ValueValue {
		leftValue := left.Value
		if right.Kind == checkruntime.Int4ValueValue {
			rightValue := langruntime.CheckedI32(right.Value)
			wideRight := int64(langruntime.CheckedI32(rightValue))
			return checkruntime.BoolValue{Kind: checkruntime.BoolValueValue, Value: leftValue > wideRight}
		}
	}
	return checkruntime.BoolUnresolved(unresolvedFlavor)
}
