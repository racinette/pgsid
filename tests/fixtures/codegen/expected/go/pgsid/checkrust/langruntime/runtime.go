package langruntime

const MaxSharedIndex = 2147483647

func CheckedIndex(value int) int {
	if value < 0 || value > MaxSharedIndex {
		panic("index outside shared numeric range")
	}
	return value
}

func CheckedI32(value int) int {
	if value < -2147483648 || value > MaxSharedIndex {
		panic("signed integer outside shared numeric range")
	}
	return value
}
