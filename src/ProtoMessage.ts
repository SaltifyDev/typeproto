import { CodedReader } from './CodedReader';
import { CodedWriter } from './CodedWriter';
import { Converter } from './Converter';
import { type ProtoDeserializer, ScalarDeserializerCompiler } from './ProtoDeserializer';
import { type ProtoSerializer, ScalarSerializerCompiler } from './ProtoSerializer';
import { type ProtoSizeCalculator, ScalarSizeCalculatorCompiler, SizeCache, SizeOf } from './ProtoSizeCalculator';
import {
    type InferProtoSpec,
    type InferProtoSpecInput,
    kTag,
    kTagLength,
    type ProtoFieldModifier,
    type ProtoFieldOptions,
    type ProtoFieldType,
    type ProtoMapFieldType,
    type ProtoMapKeyType,
    type ProtoSpec,
    type ProtoValueType,
} from './ProtoSpec';
import { type ScalarType, ScalarTypeDefaultValue } from './ScalarType';
import { WireType } from './WireType';

export interface ProtoModel extends Record<string, ProtoSpec<ProtoFieldType, boolean, boolean>> {}

export type InferProtoModel<T extends ProtoModel | ProtoMessage<ProtoModel>> =
    T extends ProtoModel
    ? { [Key in keyof T]: InferProtoSpec<T[Key]> }
    : T extends ProtoMessage<infer M>
    ? InferProtoModel<M>
    : never;

export type InferProtoModelInput<T extends ProtoModel | ProtoMessage<ProtoModel>> =
    T extends ProtoModel
    ? Partial<{ [Key in keyof T]: InferProtoSpecInput<T[Key]> }>
    : T extends ProtoMessage<infer M>
    ? InferProtoModelInput<M>
    : never;

type ProtoMessageFieldType = Exclude<ProtoValueType, ScalarType>;

function isMapFieldType(type: ProtoFieldType): type is ProtoMapFieldType {
    return Array.isArray(type);
}

function isMessageValueType(type: ProtoValueType): type is ProtoMessageFieldType {
    return typeof type === 'function' || (typeof type === 'object' && type !== null && !Array.isArray(type));
}

function isMessageFieldType(type: ProtoFieldType): type is ProtoMessageFieldType {
    return typeof type === 'function' || (typeof type === 'object' && type !== null && !Array.isArray(type));
}

function compileScalarSizeCalculator<T extends ScalarType>(
    type: T,
    spec: ProtoSpec<T, boolean, boolean>
): ProtoSizeCalculator {
    return ScalarSizeCalculatorCompiler[type](spec);
}

function compileScalarSerializer<T extends ScalarType>(
    type: T,
    spec: ProtoSpec<T, boolean, boolean>
): ProtoSerializer<any> {
    return ScalarSerializerCompiler[type](spec);
}

function compileScalarDeserializer<T extends ScalarType>(
    type: T,
    key: string,
    spec: ProtoSpec<T, boolean, boolean>
): ProtoDeserializer {
    return ScalarDeserializerCompiler[type](key, spec);
}

type CompiledSerializer = (data: any, writer: CodedWriter, cache: SizeCache) => void;

interface CompiledField {
    key: string;
    calculateSize: ProtoSizeCalculator;
    serialize: CompiledSerializer;
}

const PackedVarintScalarTypes = new Set<ScalarType>([
    'int32',
    'uint32',
    'sint32',
    'int64',
    'uint64',
    'sint64',
]);

const MAX_FAST_FIELD_NUMBER = 128;

export class ProtoMessage<const T extends ProtoModel> {
    private static compiledMessages = new WeakMap<ProtoModel, ProtoMessage<ProtoModel>>();

    private readonly compiledFields: CompiledField[] = [];
    private readonly needsSizeCache: boolean = false;

    private readonly fieldDefaultValues: [string, any | (() => any)][] = [];
    private readonly fastFieldDeserializers: (ProtoDeserializer | undefined)[] = [];
    private sparseFieldDeserializers: Map<number, ProtoDeserializer> | undefined;

    private constructor(readonly model: T) {
        for (const key in model) {
            const spec = model[key];
            const type = spec.type;
            if (isMapFieldType(type)) {
                this.needsSizeCache = true;
                const [keyType, valueType] = type;
                const keySpec = ProtoField(1, keyType);
                const valueSpec = ProtoField(2, valueType);
                const keySizeCalculator = compileScalarSizeCalculator(keyType, keySpec);
                const keySerializer = compileScalarSerializer(keyType, keySpec) as CompiledSerializer;
                const keyDeserializer = compileScalarDeserializer(keyType, 'key', keySpec);

                let valueSizeCalculator: ProtoSizeCalculator;
                let valueSerializer: CompiledSerializer;
                let valueDeserializer: ProtoDeserializer;
                let createValueDefault: () => any;

                if (isMessageValueType(valueType)) {
                    let resolvedValueMessage: ProtoMessage<ProtoModel> | undefined =
                        valueType instanceof ProtoMessage ? valueType : undefined;
                    const resolveValueMessage = (): ProtoMessage<ProtoModel> => {
                        if (resolvedValueMessage === undefined) {
                            const target = typeof valueType === 'function' ? valueType() : valueType;
                            resolvedValueMessage = target instanceof ProtoMessage ? target : ProtoMessage.of(target);
                        }
                        return resolvedValueMessage;
                    };

                    valueSizeCalculator = (data, cache) => {
                        const message = resolvedValueMessage ?? resolveValueMessage();
                        const slot = cache.reserve();
                        const bodySize = message.calculateSerializedSize(data, cache);
                        cache.set(slot, bodySize);
                        return valueSpec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                    };
                    valueSerializer = (data, writer, cache) => {
                        const message = resolvedValueMessage ?? resolveValueMessage();
                        const bodySize = cache.next();
                        writer.writeVarint(valueSpec[kTag]);
                        writer.writeVarint(bodySize);
                        message.write(data, writer, cache);
                    };
                    valueDeserializer = (draft, reader) => {
                        const message = resolvedValueMessage ?? resolveValueMessage();
                        const item = message.createDraft();
                        const length = reader.readVarint();
                        const offset = reader.offset;
                        message.read(item, reader, offset + length);
                        draft.value = item;
                    };
                    createValueDefault = () => (resolvedValueMessage ?? resolveValueMessage()).createDraft();
                } else {
                    const scalarValueType = valueType;
                    const scalarValueSpec = valueSpec as ProtoSpec<typeof scalarValueType, false, false>;
                    valueSizeCalculator = compileScalarSizeCalculator(scalarValueType, scalarValueSpec);
                    valueSerializer = compileScalarSerializer(scalarValueType, scalarValueSpec) as CompiledSerializer;
                    valueDeserializer = compileScalarDeserializer(scalarValueType, 'value', scalarValueSpec);
                    createValueDefault = () => ScalarTypeDefaultValue[valueType];
                }

                this.compiledFields.push({
                    key,
                    calculateSize: (data: ReadonlyMap<any, any>, cache) => {
                        let size = 0;
                        for (const [entryKey, entryValue] of data) {
                            const slot = cache.reserve();
                            const bodySize =
                                keySizeCalculator(entryKey, cache) +
                                valueSizeCalculator(entryValue, cache);
                            cache.set(slot, bodySize);
                            size += spec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                        }
                        return size;
                    },
                    serialize: (data: ReadonlyMap<any, any>, writer, cache) => {
                        for (const [entryKey, entryValue] of data) {
                            const bodySize = cache.next();
                            writer.writeVarint(spec[kTag]);
                            writer.writeVarint(bodySize);
                            keySerializer(entryKey, writer, cache);
                            valueSerializer(entryValue, writer, cache);
                        }
                    },
                });
                if (spec.optional) {
                    this.fieldDefaultValues.push([key, undefined]);
                } else {
                    this.fieldDefaultValues.push([key, () => new Map()]);
                }
                this.registerFieldDeserializer(spec.fieldNumber, (draft, reader) => {
                    const length = reader.readVarint();
                    const endOffset = reader.offset + length;
                    const entryDraft = {
                        key: ScalarTypeDefaultValue[keyType],
                        value: createValueDefault(),
                    };

                    while (reader.offset < endOffset) {
                        const tag = reader.readVarint();
                        const fieldNumber = tag >>> 3;
                        const wireType = tag & 0x07;
                        if (fieldNumber === 1) {
                            keyDeserializer(entryDraft, reader, wireType);
                        } else if (fieldNumber === 2) {
                            valueDeserializer(entryDraft, reader, wireType);
                        } else {
                            reader.skip(wireType);
                        }
                    }

                    if (draft[key] === undefined) {
                        draft[key] = new Map();
                    }
                    draft[key].set(entryDraft.key, entryDraft.value);
                });
            } else if (isMessageFieldType(type)) {
                this.needsSizeCache = true;
                const messageType = type;
                let resolvedMessage: ProtoMessage<ProtoModel> | undefined =
                    messageType instanceof ProtoMessage ? messageType : undefined;
                const resolveMessage = (): ProtoMessage<ProtoModel> => {
                    if (resolvedMessage === undefined) {
                        const target = typeof messageType === 'function' ? messageType() : messageType;
                        resolvedMessage = target instanceof ProtoMessage ? target : ProtoMessage.of(target);
                    }
                    return resolvedMessage;
                };
                if (spec.repeated) {
                    this.compiledFields.push({
                        key,
                        calculateSize: (data, cache) => {
                            let size = spec[kTagLength] * data.length;
                            const message = resolvedMessage ?? resolveMessage();
                            for (const item of data) {
                                const slot = cache.reserve();
                                const bodySize = message.calculateSerializedSize(item, cache);
                                cache.set(slot, bodySize);
                                size += SizeOf.varint32(bodySize) + bodySize;
                            }
                            return size;
                        },
                        serialize: (data, writer, cache) => {
                            const message = resolvedMessage ?? resolveMessage();
                            for (const item of data) {
                                const bodySize = cache.next();
                                writer.writeVarint(spec[kTag]);
                                writer.writeVarint(bodySize);
                                message.write(item, writer, cache);
                            }
                        },
                    });
                    this.fieldDefaultValues.push([key, () => []]);
                    this.registerFieldDeserializer(spec.fieldNumber, (draft, reader) => {
                        const message = resolvedMessage ?? resolveMessage();
                        const item = message.createDraft();
                        const length = reader.readVarint();
                        const offset = reader.offset;
                        message.read(item, reader, offset + length);
                        draft[key].push(item);
                    });
                } else {
                    this.compiledFields.push({
                        key,
                        calculateSize: (data, cache) => {
                            const message = resolvedMessage ?? resolveMessage();
                            const slot = cache.reserve();
                            const bodySize = message.calculateSerializedSize(data, cache);
                            cache.set(slot, bodySize);
                            return spec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                        },
                        serialize: (data, writer, cache) => {
                            const message = resolvedMessage ?? resolveMessage();
                            const bodySize = cache.next();
                            writer.writeVarint(spec[kTag]);
                            writer.writeVarint(bodySize);
                            message.write(data, writer, cache);
                        },
                    });
                    if (spec.optional) {
                        this.fieldDefaultValues.push([key, undefined]);
                    } else {
                        this.fieldDefaultValues.push([key, () => (resolvedMessage ?? resolveMessage()).createDraft()]);
                    }
                    this.registerFieldDeserializer(spec.fieldNumber, (draft, reader) => {
                        const message = resolvedMessage ?? resolveMessage();
                        const item = message.createDraft();
                        const length = reader.readVarint();
                        const offset = reader.offset;
                        message.read(item, reader, offset + length);
                        draft[key] = item;
                    });
                }
            } else {
                const scalarType = type as ScalarType;
                const scalarSpec = spec as ProtoSpec<typeof scalarType, boolean, boolean>;
                if (scalarType === 'string' || (spec.repeated && spec.packed && PackedVarintScalarTypes.has(scalarType))) {
                    this.needsSizeCache = true;
                }
                this.compiledFields.push({
                    key,
                    calculateSize: compileScalarSizeCalculator(scalarType, scalarSpec),
                    serialize: compileScalarSerializer(scalarType, scalarSpec) as CompiledSerializer,
                });
                if (spec.repeated) {
                    this.fieldDefaultValues.push([key, () => []]);
                } else if (spec.optional) {
                    this.fieldDefaultValues.push([key, undefined]);
                } else {
                    this.fieldDefaultValues.push([key, ScalarTypeDefaultValue[scalarType]]);
                }
                this.registerFieldDeserializer(
                    spec.fieldNumber,
                    compileScalarDeserializer(
                        scalarType,
                        key,
                        scalarSpec
                    )
                );
            }
        }
    }

    private registerFieldDeserializer(fieldNumber: number, deserializer: ProtoDeserializer): void {
        if (fieldNumber >= 0 && fieldNumber <= MAX_FAST_FIELD_NUMBER) {
            while (this.fastFieldDeserializers.length <= fieldNumber) {
                this.fastFieldDeserializers.push(undefined);
            }
            this.fastFieldDeserializers[fieldNumber] = deserializer;
        } else {
            if (this.sparseFieldDeserializers === undefined) {
                this.sparseFieldDeserializers = new Map();
            }
            this.sparseFieldDeserializers.set(fieldNumber, deserializer);
        }
    }

    private calculateSerializedSize(message: InferProtoModelInput<T>, cache: SizeCache): number {
        let size = 0;
        const fields = this.compiledFields;
        for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            const value = message[field.key];
            if (value !== undefined) {
                size += field.calculateSize(value, cache);
            }
        }
        return size;
    }

    private write(message: InferProtoModelInput<T>, writer: CodedWriter, cache: SizeCache) {
        const fields = this.compiledFields;
        for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            const value = message[field.key];
            if (value !== undefined) {
                field.serialize(value, writer, cache);
            }
        }
    }

    private createDraft(): InferProtoModel<T> {
        const draft: any = {};
        for (const [key, valueOrSupplier] of this.fieldDefaultValues) {
            draft[key] = typeof valueOrSupplier === 'function' ? valueOrSupplier() : valueOrSupplier;
        }
        return draft;
    }

    private read(draft: InferProtoModel<T>, reader: CodedReader, limit: number = reader.length) {
        const fastDeserializers = this.fastFieldDeserializers;
        const sparseDeserializers = this.sparseFieldDeserializers;
        while (reader.offset < limit) {
            const tag = reader.readVarint();
            const fieldNumber = tag >>> 3;
            const wireType = tag & 0x07;
            const deserializer =
                fieldNumber < fastDeserializers.length
                    ? fastDeserializers[fieldNumber]
                    : sparseDeserializers?.get(fieldNumber);
            if (deserializer === undefined) {
                reader.skip(wireType);
                continue;
            }
            deserializer(draft, reader, wireType);
        }
    }

    encode(message: InferProtoModelInput<T>): Buffer {
        const cache = this.needsSizeCache ? new SizeCache() : (undefined as unknown as SizeCache);
        const size = this.calculateSerializedSize(message, cache);
        const writer = new CodedWriter(size);
        this.write(message, writer, cache);
        return writer.build();
    }

    decode(buffer: Buffer): InferProtoModel<T> {
        const reader = new CodedReader(buffer);
        const draft = this.createDraft();
        this.read(draft, reader);
        return draft;
    }

    static of<const T extends ProtoModel>(model: T): ProtoMessage<T> {
        let message = ProtoMessage.compiledMessages.get(model);
        if (message === undefined) {
            message = new ProtoMessage(model);
            ProtoMessage.compiledMessages.set(model, message);
        }
        return message as ProtoMessage<T>;
    }
}

const ScalarTypeToWireType: Record<ScalarType, WireType> = {
    double: WireType.Fixed64,
    float: WireType.Fixed32,
    int64: WireType.Varint,
    uint64: WireType.Varint,
    int32: WireType.Varint,
    fixed64: WireType.Fixed64,
    fixed32: WireType.Fixed32,
    bool: WireType.Varint,
    string: WireType.LengthDelimited,
    bytes: WireType.LengthDelimited,
    uint32: WireType.Varint,
    sfixed32: WireType.Fixed32,
    sfixed64: WireType.Fixed64,
    sint32: WireType.Varint,
    sint64: WireType.Varint,
};

export function ProtoField<T extends ProtoFieldType>(
    fieldNumber: number,
    type: T
): ProtoSpec<T, false, false>;
export function ProtoField<T extends ProtoMapFieldType>(
    fieldNumber: number,
    type: T,
    modifier: 'optional'
): ProtoSpec<T, true, false>;
export function ProtoField<T extends ProtoFieldType>(
    fieldNumber: number,
    type: T,
    modifier: 'optional'
): ProtoSpec<T, true, false>;
export function ProtoField<T extends ProtoFieldType>(
    fieldNumber: number,
    type: T,
    modifier: 'repeated',
    options?: ProtoFieldOptions<'repeated'>
): ProtoSpec<T, false, true>;
export function ProtoField<T extends ProtoFieldType>(
    fieldNumber: number,
    type: T,
    modifier?: ProtoFieldModifier,
    options?: ProtoFieldOptions
): ProtoSpec<T, boolean, boolean> {
    if (isMapFieldType(type)) {
        const [keyType, valueType] = type;
        if (!MapKeyWireTypes.has(keyType)) {
            throw new Error(`Unsupported map key type: ${String(keyType)}`);
        }
        if (isMapFieldType(valueType as ProtoFieldType)) {
            throw new Error('Map values cannot be map types.');
        }
        if (modifier === 'repeated') {
            throw new Error('Map fields cannot be repeated.');
        }
        if (options?.packed !== undefined) {
            throw new Error('Map fields cannot be packed.');
        }
    }
    if (modifier === 'repeated' && options?.packed === undefined) {
        options = { ...options, packed: true };
    }
    const tag = Converter.tag(
        fieldNumber,
        isMapFieldType(type) || isMessageFieldType(type)
            ? WireType.LengthDelimited
            : options?.packed
            ? WireType.LengthDelimited
            : ScalarTypeToWireType[type]
    );
    return {
        fieldNumber,
        type,
        optional: modifier === 'optional',
        repeated: modifier === 'repeated',
        packed: options?.packed,
        [kTag]: tag,
        [kTagLength]: SizeOf.varint32(tag),
    };
}

const MapKeyWireTypes = new Set<ProtoMapKeyType>([
    'int32',
    'int64',
    'uint32',
    'uint64',
    'fixed32',
    'fixed64',
    'sfixed32',
    'sfixed64',
    'sint32',
    'sint64',
    'bool',
    'string',
]);
