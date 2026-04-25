function hasBuffer(): boolean {
    return typeof globalThis !== 'undefined' && typeof globalThis.Buffer !== 'undefined' && typeof globalThis.Buffer.from === 'function';
}

if (!hasBuffer()) {
    throw new Error('Buffer is not available in this environment. TypeProto requires Buffer API support.');
}

export type { InferProtoModel, InferProtoModelInput, ProtoModel } from './ProtoMessage';
export { ProtoField, ProtoMessage } from './ProtoMessage';
export type {
    InferProtoSpec,
    InferProtoSpecInput,
    ProtoMapFieldType,
    ProtoMapKeyType,
    ProtoSpec,
    ScalarTypeToTsType,
} from './ProtoSpec';
export type { ScalarType } from './ScalarType';
