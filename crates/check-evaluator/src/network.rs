#[derive(Clone, Copy)]
pub struct NetworkWord {
    pub value: i32,
}

pub fn network_address_word(address: NetworkAddress, index: usize) -> i32 {
    if index == 0 {
        return address.word0;
    }
    if index == 1 {
        return address.word1;
    }
    if index == 2 {
        return address.word2;
    }
    if index == 3 {
        return address.word3;
    }
    if index == 4 {
        return address.word4;
    }
    if index == 5 {
        return address.word5;
    }
    if index == 6 {
        return address.word6;
    }
    address.word7
}

pub fn network_cidr_host_bits_zero(address: NetworkAddress) -> bool {
    let mut remaining = address.prefix;
    let mut word_index: usize = 0;
    let mut word_count: usize = 8;
    if address.family == 4 {
        word_count = 2;
    } else if address.family != 6 {
        return false;
    };
    if remaining < 0 || remaining > (word_count as i32) * 16 {
        return false;
    };
    while word_index < word_count {
        let mut bits = remaining;
        if bits > 16 {
            bits = 16;
        };
        remaining = remaining - bits;
        let mut divisor: i32 = 1;
        let mut padding = 16 - bits;
        while padding > 0 {
            divisor = divisor * 2;
            padding = padding - 1;
        };
        if network_address_word(address, word_index) % divisor != 0 {
            return false;
        };
        word_index += 1;
    };
    true
}

pub fn network_address_byte(address: NetworkAddress, index: usize, high: bool) -> i32 {
    let word = network_address_word(address, index);
    if high {
        return word / 256;
    }
    word % 256
}

// bitncmp's memcmp over the whole bytes of the first `bits` bits.
pub fn network_byte_difference(left: NetworkAddress, right: NetworkAddress, bits: i32) -> i32 {
    let mut index: usize = 0;
    let mut remaining = bits;
    let mut high = true;
    while remaining >= 8 {
        let a = network_address_byte(left, index, high);
        let b = network_address_byte(right, index, high);
        if a != b {
            return a - b;
        }
        remaining = remaining - 8;
        if high {
            high = false;
        } else {
            high = true;
            index += 1;
        };
    }
    0
}

pub fn network_prefix_compare(left: NetworkAddress, right: NetworkAddress, bits: i32) -> i32 {
    let mut index: usize = 0;
    let mut remaining = bits;
    let mut high = true;
    while remaining >= 8 {
        let a = network_address_byte(left, index, high);
        let b = network_address_byte(right, index, high);
        if a != b {
            return a - b;
        }
        remaining = remaining - 8;
        if high {
            high = false;
        } else {
            high = true;
            index += 1;
        };
    }
    if remaining > 0 {
        let mut padding = 8 - remaining;
        let mut divisor: i32 = 1;
        while padding > 0 {
            divisor = divisor * 2;
            padding = padding - 1;
        }
        let a = network_address_byte(left, index, high) / divisor;
        let b = network_address_byte(right, index, high) / divisor;
        if a < b {
            return -1;
        }
        if a > b {
            return 1;
        }
    }
    0
}

fn network_parse(value: &str, cidr: bool) -> NetworkValue {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() == 0 {
        return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
    }
    let mut end = chars.len();
    let mut family: usize = 4;
    let mut scan: usize = 0;
    while scan < chars.len() {
        if chars[scan] == ':' {
            family = 6;
        }
        if chars[scan] == '/' {
            if end != chars.len() {
                return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
            }
            end = scan;
        }
        scan += 1;
    }
    let mut prefix: i32 = 32;
    if family == 6 {
        prefix = 128;
    }
    if end != chars.len() {
        let mut index = end + 1;
        if index == chars.len() {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
        if family == 6 && chars[index] == '0' && index + 1 < chars.len() {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
        prefix = 0;
        while index < chars.len() {
            let digit = hex_digit(chars[index]);
            if digit > 9 {
                return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
            }
            if family == 4 {
                let wide_prefix = prefix as i64;
                let wide_digit = digit as i64;
                let next_prefix: i64 = wide_prefix * 10i64 + wide_digit;
                prefix = next_prefix as i32;
            } else {
                prefix = prefix * 10 + digit;
                if prefix > 128 {
                    return NetworkValue::Error(make_sql_error(
                        SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    ));
                }
            }
            index += 1;
        }
        if prefix < 0 || (family == 4 && prefix > 32) {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
    }
    let mut words: Vec<NetworkWord> = Vec::new();
    let mut index: usize = 0;
    if family == 4 {
        let mut octets: Vec<NetworkWord> = Vec::new();
        let mut octet_count: i32 = 0;
        if cidr && end > 2 && chars[0] == '0' && (chars[1] == 'x' || chars[1] == 'X') {
            index = 2;
            while index < end {
                let high = hex_digit(chars[index]);
                if high > 15 || octets.len() == 4 {
                    return NetworkValue::Error(make_sql_error(
                        SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    ));
                }
                index += 1;
                let mut low: i32 = 0;
                if index < end {
                    low = hex_digit(chars[index]);
                    if low > 15 {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                    index += 1;
                }
                octets.push(NetworkWord {
                    value: high * 16 + low,
                });
                octet_count = octet_count + 1;
            }
        } else {
            while index < end {
                let begin = index;
                let mut octet: i32 = 0;
                while index < end && chars[index] != '.' {
                    let digit = hex_digit(chars[index]);
                    if digit > 9 {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                    octet = octet * 10 + digit;
                    if octet > 255 {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                    index += 1;
                }
                if begin == index || octets.len() == 4 {
                    return NetworkValue::Error(make_sql_error(
                        SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    ));
                }
                octets.push(NetworkWord { value: octet });
                octet_count = octet_count + 1;
                if index < end {
                    index += 1;
                    if index == end && cidr {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                }
            }
        }
        if octets.len() == 0 {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
        if end == chars.len() {
            if cidr {
                prefix = 8;
                if octets[0].value >= 240 {
                    prefix = 32;
                } else if octets[0].value >= 224 {
                    prefix = 8;
                } else if octets[0].value >= 192 {
                    prefix = 24;
                } else if octets[0].value >= 128 {
                    prefix = 16;
                }
                if prefix < octet_count * 8 {
                    prefix = octet_count * 8;
                }
                if prefix == 8 && octets[0].value == 224 {
                    prefix = 4;
                }
            } else if octets.len() != 4 {
                return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
            };
        } else if cidr == false && prefix / 8 > octet_count {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
        while octets.len() < 4 {
            octets.push(NetworkWord { value: 0 });
        }
        words.push(NetworkWord {
            value: octets[0].value * 256 + octets[1].value,
        });
        words.push(NetworkWord {
            value: octets[2].value * 256 + octets[3].value,
        });
    } else {
        let mut compression: usize = 9;
        if end > 0 && chars[0] == ':' {
            if end < 2 || chars[1] != ':' {
                return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
            }
            compression = 0;
            index = 2;
        }
        while index < end {
            let begin = index;
            let mut stop = index;
            let mut dotted = false;
            while stop < end && chars[stop] != ':' {
                if chars[stop] == '.' {
                    dotted = true;
                }
                stop += 1;
            }
            if dotted {
                if stop != end || words.len() > 6 {
                    return NetworkValue::Error(make_sql_error(
                        SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    ));
                }
                let mut octets: Vec<NetworkWord> = Vec::new();
                while index < end {
                    let start = index;
                    let mut octet: i32 = 0;
                    while index < end && chars[index] != '.' {
                        let digit = hex_digit(chars[index]);
                        if digit > 9 || (index > start && chars[start] == '0') {
                            return NetworkValue::Error(make_sql_error(
                                SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                            ));
                        }
                        octet = octet * 10 + digit;
                        if octet > 255 {
                            return NetworkValue::Error(make_sql_error(
                                SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                            ));
                        }
                        index += 1;
                    }
                    if octets.len() == 4 {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                    octets.push(NetworkWord { value: octet });
                    if index < end {
                        index += 1;
                        if index == end {
                            if end == chars.len() || octets.len() == 4 {
                                return NetworkValue::Error(make_sql_error(
                                    SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                                ));
                            }
                            octets.push(NetworkWord { value: 0 });
                        }
                    }
                }
                while octets.len() < 4 {
                    octets.push(NetworkWord { value: 0 });
                }
                words.push(NetworkWord {
                    value: octets[0].value * 256 + octets[1].value,
                });
                words.push(NetworkWord {
                    value: octets[2].value * 256 + octets[3].value,
                });
            } else {
                if stop == begin || stop - begin > 4 || words.len() == 8 {
                    return NetworkValue::Error(make_sql_error(
                        SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    ));
                }
                let mut word: i32 = 0;
                while index < stop {
                    let digit = hex_digit(chars[index]);
                    if digit > 15 {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    }
                    word = word * 16 + digit;
                    index += 1;
                }
                words.push(NetworkWord { value: word });
                if index < end {
                    index += 1;
                    if index < end && chars[index] == ':' {
                        if compression != 9 {
                            return NetworkValue::Error(make_sql_error(
                                SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                            ));
                        }
                        compression = words.len();
                        index += 1;
                    } else if index == end && end == chars.len() {
                        return NetworkValue::Error(make_sql_error(
                            SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                        ));
                    };
                }
            };
        }
        if compression != 9 {
            let word_count = words.len();
            if word_count >= 8 {
                return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
            }
            while words.len() < 8 {
                words.push(NetworkWord { value: 0 });
            }
            let mut source = word_count;
            let mut dest: usize = 8;
            while source > compression {
                source = source - 1;
                dest = dest - 1;
                words[dest] = words[source];
                words[source] = NetworkWord { value: 0 };
            }
        }
        if words.len() != 8 {
            return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
        }
    }
    while words.len() < 8 {
        words.push(NetworkWord { value: 0 });
    }
    let address = NetworkAddress {
        family: family,
        prefix: prefix,
        word0: words[0].value,
        word1: words[1].value,
        word2: words[2].value,
        word3: words[3].value,
        word4: words[4].value,
        word5: words[5].value,
        word6: words[6].value,
        word7: words[7].value,
    };
    if cidr && network_cidr_host_bits_zero(address) == false {
        return NetworkValue::Error(make_sql_error(SQL_ERROR_INVALID_TEXT_REPRESENTATION));
    };
    NetworkValue::Value(address)
}

pub fn network_from_text(input: TextValue) -> NetworkValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return NetworkValue::Error(error);
    }
    let mut condition_flavor_423_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_423_4 < 1 { condition_flavor_423_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_423_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return network_unresolved(condition_flavor_423_4);
    }
    if input == TextValue::Null {
        return NetworkValue::Null;
    }
    if let TextValue::Value(value) = input {
        return network_parse(value.as_str(), false);
    }
    network_unresolved(unresolved_flavor)
}

pub fn cidr_from_text(input: TextValue) -> NetworkValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return NetworkValue::Error(error);
    }
    let mut condition_flavor_442_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_442_4 < 1 { condition_flavor_442_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_442_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return network_unresolved(condition_flavor_442_4);
    }
    if input == TextValue::Null {
        return NetworkValue::Null;
    }
    if let TextValue::Value(value) = input {
        return network_parse(value.as_str(), true);
    }
    network_unresolved(unresolved_flavor)
}
