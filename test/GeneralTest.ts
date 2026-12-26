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

