import { ProtoField, ProtoMessage } from '../src';

import assert from 'node:assert/strict';

const NestedValue = ProtoMessage.of({
    count: ProtoField(1, 'uint32'),
    label: ProtoField(2, 'string', 'optional'),
});

const TestMessage = ProtoMessage.of({
    idToName: ProtoField(1, ['uint32', 'string']),
    userToValue: ProtoField(2, ['string', NestedValue]),
    optionalFlags: ProtoField(3, ['bool', 'uint32'], 'optional'),
    bigMap: ProtoField(4, ['uint64', 'string']),
});

const encoded = TestMessage.encode({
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

const decoded = TestMessage.decode(encoded);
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

const decodedDefault = TestMessage.decode(Buffer.alloc(0));
assert.deepEqual(Array.from(decodedDefault.idToName.entries()), []);
assert.deepEqual(Array.from(decodedDefault.userToValue.entries()), []);
assert.equal(decodedDefault.optionalFlags, undefined);
assert.deepEqual(Array.from(decodedDefault.bigMap.entries()), []);

const optionalRoundTrip = TestMessage.decode(TestMessage.encode({
    optionalFlags: new Map([
        [true, 1],
        [false, 2],
    ]),
}));
assert.deepEqual(Array.from(optionalRoundTrip.optionalFlags?.entries() ?? []), [
    [true, 1],
    [false, 2],
]);

console.log('Map tests passed');
