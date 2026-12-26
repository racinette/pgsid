import { must } from '../../packages/runtime/src/pg/must.js'
import { textValueSuite } from './text-value-suite.js'
import { compositeOf } from '../support/typescript-composites.js'

// An address of each family at each end of its prefix lengths, the forms the server reads one in,
// and texts it refuses.
const addresses = [
  '192.168.0.1',
  '192.168.0.1/32',
  '192.168.0.1/24',
  '192.168.0.0/24',
  '192.168.0.0/16',
  '10.0.0.0/8',
  '10',
  '10.1',
  '10.1.2.0/23',
  '0.0.0.0/0',
  '255.255.255.255',
  '::',
  '::/0',
  '::1',
  '2001:db8::/32',
  '2001:DB8:0:0:0:0:0:1/64',
  '::ffff:192.0.2.1',
  '1:2:3:4:5:6:7::',
  'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
  '',
  ' 10.0.0.1',
  '256.0.0.1',
  '10.0.0.1/33',
  '10.0.0.1/',
  '::/129',
  '1::2::3',
  'fe80::1%eth0',
  'localhost',
  '١٠.0.0.1',
]
const macs = [
  '08:00:2b:01:02:03',
  '08-00-2B-01-02-03',
  '08002b:010203',
  '0800.2b01.0203',
  '08002b010203',
  '00:00:00:00:00:00',
  'ff:ff:ff:ff:ff:ff',
  '80:00:00:00:00:00',
  ' 08:00:2b:01:02:03 ',
  '',
  '08:00:2b:01:02',
  '08:00:2g:01:02:03',
  '100:00:2b:01:02:03',
  '08:00:2b:01:02:03 x',
]
textValueSuite({
  name: 'networks',
  types: [
    { name: 'inet', module: 'pg/network', type: 'Inet', texts: addresses },
    { name: 'cidr', module: 'pg/network', type: 'Cidr', texts: addresses, keyedAs: 'inet' },
    { name: 'macaddr', module: 'pg/macaddr', type: 'Macaddr', texts: macs },
    {
      name: 'macaddr8',
      module: 'pg/macaddr',
      type: 'Macaddr8',
      texts: [
        ...macs,
        '08:00:2b:01:02:03:04:05',
        '08002b0102030405',
        'ff:ff:ff:ff:ff:ff:ff:ff',
        '80:00:00:00:00:00:00:00',
        '08:00:2b:01:02:03:',
        '08:00:2b:01:02:03:04',
      ],
    },
  ],
  schema: `CREATE DOMAIN lan AS inet CONSTRAINT lan_private CHECK (VALUE << '10.0.0.0/8');
CREATE TYPE inetrange AS RANGE (subtype = inet);
CREATE TYPE port AS (host inet, net cidr, mac macaddr, wide macaddr8);
CREATE TABLE held (
  n int PRIMARY KEY,
  host inet,
  net cidr,
  mac macaddr,
  wide macaddr8,
  hosts inet[],
  macs macaddr[],
  span inetrange,
  kept lan,
  port port,
  CONSTRAINT held_host CHECK (family(host) = 4 AND masklen(host) > 8),
  CONSTRAINT held_net CHECK (net <<= '10.0.0.0/8'),
  CONSTRAINT held_mac CHECK (mac < 'f0:00:00:00:00:00'),
  CONSTRAINT held_wide CHECK (wide::macaddr <> '00:00:00:00:00:00'),
  CONSTRAINT held_first CHECK (hosts[1] >= '10.0.0.0/8'),
  CONSTRAINT held_port CHECK ((port).net >> (port).host)
);
`,
  columns: {
    host: {
      typescript: (pg) => must(pg['inet']!('10.1.2.3/16')),
      go: 'pgsid.MustParseInet("10.1.2.3/16")',
      rust: 'Inet::parse("10.1.2.3/16").unwrap()',
    },
    net: {
      typescript: (pg) => must(pg['cidr']!('10.1.0.0/16')),
      go: 'pgsid.MustParseCidr("10.1.0.0/16")',
      rust: 'Cidr::parse("10.1.0.0/16").unwrap()',
    },
    mac: {
      typescript: (pg) => must(pg['macaddr']!('08:00:2b:01:02:03')),
      go: 'pgsid.MustParseMacaddr("08:00:2b:01:02:03")',
      rust: 'Macaddr::from_bytes([8, 0, 0x2b, 1, 2, 3])',
    },
    wide: {
      typescript: (pg) => must(pg['macaddr8']!('08:00:2b:ff:fe:02:03:04')),
      go: 'pgsid.MustParseMacaddr8("08:00:2b:ff:fe:02:03:04")',
      rust: 'Macaddr8::from_bytes([8, 0, 0x2b, 0xff, 0xfe, 2, 3, 4])',
    },
    hosts: {
      typescript: (pg) => [must(pg['inet']!('::1')), null, must(pg['inet']!('10.0.0.1/8'))],
      go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Inet]{some(pgsid.MustParseInet("::1")), {}, some(pgsid.MustParseInet("10.0.0.1/8"))})',
      rust: 'PgArray::new(vec![Some(Inet::parse("::1").unwrap()), None, Some(Inet::parse("10.0.0.1/8").unwrap())]).unwrap()',
    },
    macs: {
      typescript: (pg) => [must(pg['macaddr']!('08:00:2b:01:02:03')), null],
      go: 'pgsid.MustNewArray1([]pgsid.Null[pgsid.Macaddr]{some(pgsid.MustParseMacaddr("08:00:2b:01:02:03")), {}})',
      rust: 'PgArray::new(vec![Some(Macaddr::from_bytes([8, 0, 0x2b, 1, 2, 3])), None]).unwrap()',
    },
    span: {
      typescript: (pg) => ({
        empty: false,
        lower: { value: must(pg['inet']!('10.0.0.1')), inclusive: true },
        upper: { value: must(pg['inet']!('::1/64')), inclusive: false },
      }),
      go: 'public.MustNewInetrange(pgsid.Inclusive(pgsid.MustParseInet("10.0.0.1")), pgsid.Exclusive(pgsid.MustParseInet("::1/64")))',
      rust: 'Inetrange::new(Bound::Included(Inet::parse("10.0.0.1").unwrap()), Bound::Excluded(Inet::parse("::1/64").unwrap())).unwrap()',
    },
    kept: {
      typescript: (pg) => must(pg['inet']!('10.0.0.1')),
      go: 'public.MustNewLan(pgsid.MustParseInet("10.0.0.1"))',
      rust: 'Lan::new(Inet::parse("10.0.0.1").unwrap()).unwrap()',
      domain: 'Lan',
    },
    port: {
      typescript: (pg) =>
        compositeOf('public.port', ['host', 'net', 'mac', 'wide'], {
          host: must(pg['inet']!('10.0.0.1')),
          net: must(pg['cidr']!('10.0.0.0/8')),
          mac: must(pg['macaddr']!('08:00:2b:01:02:03')),
          wide: must(pg['macaddr8']!('08:00:2b:01:02:03:04:05')),
        }),
      go: 'public.NewPort(public.PortFields{Host: some(pgsid.MustParseInet("10.0.0.1")), Net: some(pgsid.MustParseCidr("10.0.0.0/8")), Mac: some(pgsid.MustParseMacaddr("08:00:2b:01:02:03")), Wide: some(pgsid.MustParseMacaddr8("08:00:2b:01:02:03:04:05"))})',
      rust: 'Port::new(PortFields { host: Some(Inet::parse("10.0.0.1").unwrap()), net: Some(Cidr::parse("10.0.0.0/8").unwrap()), mac: Some(Macaddr::from_bytes([8, 0, 0x2b, 1, 2, 3])), wide: Some(Macaddr8::from_bytes([8, 0, 0x2b, 1, 2, 3, 4, 5])) })',
    },
  },
  judged: [
    ['host', 'Inet', '10.0.0.1/9'],
    ['host', 'Inet', '10.0.0.1/8'],
    ['host', 'Inet', '::1'],
    ['net', 'Cidr', '10.0.0.0/8'],
    ['net', 'Cidr', '10.0.0.0/7'],
    ['net', 'Cidr', '11.0.0.0/16'],
    ['mac', 'Macaddr', 'ef:ff:ff:ff:ff:ff'],
    ['mac', 'Macaddr', 'f0:00:00:00:00:00'],
    ['wide', 'Macaddr8', '08:00:2b:ff:fe:01:02:03'],
    ['wide', 'Macaddr8', '00:00:00:ff:fe:00:00:00'],
    ['wide', 'Macaddr8', '08:00:2b:01:02:03:04:05'],
    ['kept', 'Inet', '10.0.0.1'],
    ['kept', 'Inet', '10.0.0.0/8'],
    ['kept', 'Inet', '192.168.0.1'],
  ],
  mistaken: [
    ['a text is no inet', "export const text: InsertHeldParams = { ...row, host: '10.0.0.1' }"],
    [
      'a cidr is no inet',
      "export const net: InsertHeldParams = { ...row, host: pg.must(pg.cidr('10')) }",
    ],
    [
      'nor an inet a cidr',
      "export const host: InsertHeldParams = { ...row, net: pg.must(pg.inet('::')) }",
    ],
    [
      'nor the longer MAC address the shorter',
      "export const mac: InsertHeldParams = { ...row, mac: pg.must(pg.macaddr8('08002b010203')) }",
    ],
    ['a prefix length is a number', "pg.inetOf(new Uint8Array(4), '24')"],
  ],
  comparable: true,
  adapters: {
    checkRustNetwork: '_checkRustNetwork.wrap',
    checkRustMacaddr: '_checkRustMacaddr.wrapMacaddr(',
    checkRustMacaddr8: '_checkRustMacaddr.wrapMacaddr8(',
  },
})
