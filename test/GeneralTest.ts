import { ProtoField, ProtoMessage } from '../src';

import assert from 'node:assert/strict';
import test from 'node:test';

const GeneralMessage = ProtoMessage.of({
    uint32Field: ProtoField(1, 'uint32'),
    fixed32Field: ProtoField(2, 'fixed32'),
    sint32Field: ProtoField(3, 'sint32'),
    boolField: ProtoField(4, 'bool'),
    stringField: ProtoField(5, 'string'),
    nestedMessageField: ProtoField(6, {
        nestedField: ProtoField(1, 'uint32'),
    }),
    repeatedMessageField: ProtoField(7, {
        nestedField: ProtoField(1, 'uint32'),
    }, 'repeated'),
    repeatedPackedField: ProtoField(8, 'uint32', 'repeated'),
    repeatedNotPackedField: ProtoField(9, 'uint32', 'repeated', { packed: false }),
});

const NestedValue = ProtoMessage.of({
    count: ProtoField(1, 'uint32'),
    label: ProtoField(2, 'string', 'optional'),
});

const MapMessage = ProtoMessage.of({
    idToName: ProtoField(1, ['uint32', 'string']),
    userToValue: ProtoField(2, ['string', NestedValue]),
    optionalFlags: ProtoField(3, ['bool', 'uint32'], 'optional'),
    bigMap: ProtoField(4, ['uint64', 'string']),
});

test('encodes and decodes scalar and nested message fields', () => {
    const value = {
        uint32Field: 1,
        fixed32Field: 2,
        sint32Field: -1,
        boolField: true,
        stringField: 'test',
        nestedMessageField: {
            nestedField: 1,
        },
        repeatedMessageField: [
            { nestedField: 1 },
            { nestedField: 2 },
        ],
        repeatedPackedField: [1, 2, 3],
        repeatedNotPackedField: [4, 5, 6],
    };

    const encoded = GeneralMessage.encode(value);
    assert.equal(
        encoded.toString('hex'),
        '08011502000000180120012a0474657374320208013a0208013a0208024203010203480448054806'
    );

    assert.deepEqual(GeneralMessage.decode(encoded), value);

    assert.deepEqual(GeneralMessage.decode(Buffer.alloc(0)), {
        uint32Field: 0,
        fixed32Field: 0,
        sint32Field: 0,
        boolField: false,
        stringField: '',
        nestedMessageField: {
            nestedField: 0,
        },
        repeatedMessageField: [],
        repeatedPackedField: [],
        repeatedNotPackedField: [],
    });

    assert.equal(GeneralMessage.encode({}).toString('hex'), '');
});

test('encodes and decodes map fields', () => {
    const encoded = MapMessage.encode({
        idToName: new Map([
            [1, 'one'],
            [2, ''],
        ]),
        userToValue: new Map([
            ['alice', { count: 7, label: 'A' }],
            ['bob', {}],
        ]),
        bigMap: new Map([
            [1n, 'first'],
        ]),
    });

    assert.equal(
        encoded.toString('hex'),
        [
            '0a07080112036f6e65',
            '0a0408021200',
            '120e0a05616c69636512050807120141',
            '12070a03626f621200',
            '2209080112056669727374',
        ].join('')
    );

    const decoded = MapMessage.decode(encoded);
    assert.deepEqual(Array.from(decoded.idToName.entries()), [
        [1, 'one'],
        [2, ''],
    ]);
    assert.deepEqual(Array.from(decoded.userToValue.entries()), [
        ['alice', { count: 7, label: 'A' }],
        ['bob', { count: 0, label: undefined }],
    ]);
    assert.equal(decoded.optionalFlags, undefined);
    assert.deepEqual(Array.from(decoded.bigMap.entries()), [
        [1n, 'first'],
    ]);

    const decodedDefault = MapMessage.decode(Buffer.alloc(0));
    assert.deepEqual(Array.from(decodedDefault.idToName.entries()), []);
    assert.deepEqual(Array.from(decodedDefault.userToValue.entries()), []);
    assert.equal(decodedDefault.optionalFlags, undefined);
    assert.deepEqual(Array.from(decodedDefault.bigMap.entries()), []);

    const optionalRoundTrip = MapMessage.decode(MapMessage.encode({
        optionalFlags: new Map([
            [true, 1],
            [false, 2],
        ]),
    }));
    assert.deepEqual(Array.from(optionalRoundTrip.optionalFlags?.entries() ?? []), [
        [true, 1],
        [false, 2],
    ]);
});

test('handles sparse field numbers, UTF-8 strings, packed sint32, lazy messages, and flat scalar messages', () => {
    const FlatMessage = ProtoMessage.of({
        id: ProtoField(1, 'uint32'),
        flag: ProtoField(2, 'bool'),
        score: ProtoField(3, 'fixed32'),
    });
    const flatEncoded = FlatMessage.encode({ id: 42, flag: true, score: 100 });
    assert.deepEqual(FlatMessage.decode(flatEncoded), { id: 42, flag: true, score: 100 });

    const LazyLeaf = ProtoMessage.of({
        name: ProtoField(1, 'string'),
    });
    const EdgeMessage = ProtoMessage.of({
        packedSint32: ProtoField(1, 'sint32', 'repeated'),
        repeatedStrings: ProtoField(2, 'string', 'repeated'),
        lazyA: ProtoField(3, () => LazyLeaf),
        lazyB: ProtoField(4, () => LazyLeaf),
        sparseField: ProtoField(500, 'uint32'),
    });

    const sharedLeaf = { name: '你好🚀' };
    const input = {
        packedSint32: [0, -1, 1, -2, 100000, -100000],
        repeatedStrings: ['', 'hello', '中文测试', '🎉'],
        lazyA: sharedLeaf,
        lazyB: sharedLeaf,
        sparseField: 999,
        extraIgnoredField: 'should-not-crash',
    } as any;

    const encoded = EdgeMessage.encode(input);
    const decoded = EdgeMessage.decode(encoded);

    assert.deepEqual(decoded, {
        packedSint32: [0, -1, 1, -2, 100000, -100000],
        repeatedStrings: ['', 'hello', '中文测试', '🎉'],
        lazyA: { name: '你好🚀' },
        lazyB: { name: '你好🚀' },
        sparseField: 999,
    });
});

test('decodes 64-bit varints, sfixed, packed/unpacked scalars, nested merges, map defaults, and unknown fields', () => {
    const AllTypes = ProtoMessage.of({
        i32: ProtoField(1, 'int32', 'repeated'),
        u64: ProtoField(2, 'uint64'),
        i64: ProtoField(3, 'int64'),
        s64: ProtoField(4, 'sint64', 'repeated'),
        f32: ProtoField(5, 'fixed32', 'repeated'),
        sf32: ProtoField(6, 'sfixed32', 'repeated'),
        f64: ProtoField(7, 'fixed64'),
        sf64: ProtoField(8, 'sfixed64'),
        bools: ProtoField(9, 'bool', 'repeated'),
        optNested: ProtoField(10, {
            a: ProtoField(1, 'uint32'),
            b: ProtoField(2, 'string'),
        }, 'optional'),
        reqNested: ProtoField(11, {
            a: ProtoField(1, 'uint32'),
            b: ProtoField(2, 'string'),
        }),
    });

    const payload = {
        i32: [0, 1, -1, 127, 128, 16384, -2147483648, 2147483647],
        u64: 0xffffffffffffffffn,
        i64: -9223372036854775808n,
        s64: [0n, -1n, 1n, -1000000000000n, 1000000000000n],
        f32: [0, 1, 0xffffffff],
        sf32: [0, -1, -2147483648, 2147483647],
        f64: 0x123456789abcdef0n,
        sf64: -1234567890123456789n,
        bools: [true, false, true],
        optNested: { a: 7, b: 'ok' },
        reqNested: { a: 10, b: 'hi' },
    };

    const encoded = AllTypes.encode(payload);
    assert.deepEqual(AllTypes.decode(encoded), payload);

    // Non-optional nested message merges when appearing multiple times on the wire
    const part1 = AllTypes.encode({ reqNested: { a: 11 } });
    const part2 = AllTypes.encode({ reqNested: { b: 'merged' } });
    const merged = AllTypes.decode(Buffer.concat([part1, part2]));
    assert.deepEqual(merged.reqNested, { a: 11, b: 'merged' });
    assert.equal(merged.optNested, undefined);

    // Unknown fields (varint, fixed64, length-delimited, fixed32) are skipped cleanly
    const unknownFields = Buffer.from([
        0xa0, 0x01, 0x80, 0x80, 0x01, // field 20 varint (multi-byte tag + value)
        0xa9, 0x01, 1, 2, 3, 4, 5, 6, 7, 8, // field 21 fixed64
        0xb2, 0x01, 3, 0x61, 0x62, 0x63, // field 22 length-delimited
        0xbd, 0x01, 1, 2, 3, 4, // field 23 fixed32
    ]);
    const withUnknown = AllTypes.decode(Buffer.concat([unknownFields, AllTypes.encode({ u64: 42n })]));
    assert.equal(withUnknown.u64, 42n);

    // Standard 10-byte sign-extended negative int32 (-1) decodes to -1
    const TenByteInt32 = ProtoMessage.of({ v: ProtoField(1, 'int32') });
    const negOne10Byte = Buffer.from([0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]);
    assert.equal(TenByteInt32.decode(negOne10Byte).v, -1);

    // Map entry omitting value field falls back to default nested message
    const entryWithoutValue = Buffer.from([
        0x12, // field 2 (userToValue), wire type 2
        0x05, // entry length = 5
        0x0a, 0x03, 0x6b, 0x65, 0x79, // field 1 (key) = "key"
    ]);
    const mapDecoded = MapMessage.decode(entryWithoutValue);
    assert.deepEqual(mapDecoded.userToValue.get('key'), { count: 0, label: undefined });
});


