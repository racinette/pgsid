// An address from its four or sixteen bytes and its prefix, refused as inet_recv or cidr_recv
// refuses the same fault.
pub fn network_from_parts(bytes: Vec<u8>, prefix: i32, cidr: bool) -> NetworkValue {
    let mut kind = "inet".to_owned();
    if cidr {
        kind = "cidr".to_owned();
    };
    if bytes.len() != 4 && bytes.len() != 16 {
        return NetworkValue::Error(sql_error_with_text(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid length in external \"",
            kind.as_str(),
            "\" value",
        ));
    };
    let mut family: usize = 4;
    let mut width: i32 = 32;
    if bytes.len() == 16 {
        family = 6;
        width = 128;
    };
    if prefix < 0 || prefix > width {
        return NetworkValue::Error(sql_error_with_text(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid bits in external \"",
            kind.as_str(),
            "\" value",
        ));
    };
    let mut octets: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < 16 {
        if index < bytes.len() {
            octets.push(bytes[index] as usize);
        } else {
            octets.push(0);
        };
        index += 1;
    }
    let address = NetworkAddress {
        family: family,
        prefix: prefix,
        word0: (octets[0] as i32) * 256 + (octets[1] as i32),
        word1: (octets[2] as i32) * 256 + (octets[3] as i32),
        word2: (octets[4] as i32) * 256 + (octets[5] as i32),
        word3: (octets[6] as i32) * 256 + (octets[7] as i32),
        word4: (octets[8] as i32) * 256 + (octets[9] as i32),
        word5: (octets[10] as i32) * 256 + (octets[11] as i32),
        word6: (octets[12] as i32) * 256 + (octets[13] as i32),
        word7: (octets[14] as i32) * 256 + (octets[15] as i32),
    };
    if cidr && network_cidr_host_bits_zero(address) == false {
        return NetworkValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid external \"cidr\" value"));
    };
    NetworkValue::Value(address)
}

// macaddr_recv reads six bytes; macaddr8_recv reads eight, or six from a six-byte message, with
// FF:FE between the third and fourth, each with pq_getmsgbyte.
fn mac_receive_context(input: ByteaValue, wide: bool, whole: bool) -> MacaddrValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return MacaddrValue::Error(error);
    };
    if input == ByteaValue::Null {
        return MacaddrValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_buffer(data);
        let mut count: usize = 6;
        let mut padded = false;
        if wide {
            count = 8;
            padded = message.bytes.len() == 6;
            if padded {
                count = 6;
            };
        };
        let taken = receive_take(message, count);
        if taken.failed {
            return MacaddrValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        if receive_unread(&taken, whole) {
            return MacaddrValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let bytes = taken.bytes;
        let mut octets: Vec<usize> = Vec::new();
        let mut index: usize = 0;
        while index < count {
            if padded && index == 3 {
                octets.push(255);
                octets.push(254);
            };
            octets.push(bytes[index] as usize);
            index += 1;
        }
        while octets.len() < 8 {
            octets.push(0);
        }
        return MacaddrValue::Value(MacAddress {
            word0: (octets[0] as i32) * 256 + (octets[1] as i32),
            word1: (octets[2] as i32) * 256 + (octets[3] as i32),
            word2: (octets[4] as i32) * 256 + (octets[5] as i32),
            word3: (octets[6] as i32) * 256 + (octets[7] as i32),
        });
    };
    macaddr_unresolved(flavor)
}

pub fn sql__pg_catalog__macaddr_recv__28ms(input: ByteaValue, whole: bool) -> MacaddrValue {
    mac_receive_context(input, false, whole)
}

pub fn sql__pg_catalog__macaddr8_recv__kzl1(input: ByteaValue, whole: bool) -> Macaddr8Value {
    let received = mac_receive_context(input, true, whole);
    let mut flavor: i32 = 0;
    if let MacaddrValue::Unknown = received { flavor = 1; };
    if let MacaddrValue::Unimplemented = received { flavor = 2; };
    if let MacaddrValue::Error(error) = received {
        return Macaddr8Value::Error(error);
    };
    if received == MacaddrValue::Null {
        return Macaddr8Value::Null;
    };
    if let MacaddrValue::Value(address) = received {
        return Macaddr8Value::Value(address);
    };
    macaddr8_unresolved(flavor)
}
