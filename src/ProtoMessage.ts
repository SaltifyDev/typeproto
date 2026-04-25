import { CodedReader } from './CodedReader';
import { CodedWriter } from './CodedWriter';
import { Converter } from './Converter';
import { type ProtoDeserializer, ScalarDeserializerCompiler } from './ProtoDeserializer';
import { type ProtoSerializer, ScalarSerializerCompiler } from './ProtoSerializer';
import { type ProtoSizeCalculator, ScalarSizeCalculatorCompiler, SizeOf } from './ProtoSizeCalculator';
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

type CompiledSerializer = (data: any, writer: CodedWriter, cache: WeakMap<object, number>) => void;

export class ProtoMessage<const T extends ProtoModel> {
    private static compiledMessages = new WeakMap<ProtoModel, ProtoMessage<ProtoModel>>();

    private readonly fieldSizeCalculators = new Map<string, ProtoSizeCalculator>();
    private readonly fieldSerializers = new Map<string, ProtoSerializer>();

    private readonly fieldDefaultValues: [string, any | (() => any)][] = [];
    private readonly fieldDeserializers = new Map<number, ProtoDeserializer>();

    private constructor(readonly model: T) {
        for (const key in model) {
            const spec = model[key];
            const type = spec.type;
            if (isMapFieldType(type)) {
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
                    let modelOrLazy: ProtoModel | undefined;
                    const resolveValueModel = () => {
                        if (modelOrLazy === undefined) {
                            if (typeof valueType === 'function') {
                                const modelOrMessage = valueType();
                                if (modelOrMessage instanceof ProtoMessage) {
                                    modelOrLazy = modelOrMessage.model;
                                } else {
                                    modelOrLazy = modelOrMessage;
                                }
                            } else if (valueType instanceof ProtoMessage) {
                                modelOrLazy = valueType.model;
                            } else {
                                modelOrLazy = valueType;
                            }
                        }
                        return modelOrLazy!;
                    };

                    valueSizeCalculator = (data, cache) => {
                        const message = ProtoMessage.of(resolveValueModel());
                        const bodySize = cache.get(data) ?? message.calculateSerializedSize(data, cache);
                        return valueSpec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                    };
                    valueSerializer = (data, writer, cache) => {
                        const message = ProtoMessage.of(resolveValueModel());
                        const bodySize = cache.get(data) ?? message.calculateSerializedSize(data, cache);
                        writer.writeVarint(valueSpec[kTag]);
                        writer.writeVarint(bodySize);
                        message.write(data, writer, cache);
                    };
                    valueDeserializer = (draft, reader) => {
                        const message = ProtoMessage.of(resolveValueModel());
                        const item = message.createDraft();
                        const length = reader.readVarint();
                        const offset = reader.offset;
                        message.read(item, reader, offset + length);
                        draft.value = item;
                    };
                    createValueDefault = () => ProtoMessage.of(resolveValueModel()).createDraft();
                } else {
                    const scalarValueType = valueType;
                    const scalarValueSpec = valueSpec as ProtoSpec<typeof scalarValueType, false, false>;
                    valueSizeCalculator = compileScalarSizeCalculator(scalarValueType, scalarValueSpec);
                    valueSerializer = compileScalarSerializer(scalarValueType, scalarValueSpec) as CompiledSerializer;
                    valueDeserializer = compileScalarDeserializer(scalarValueType, 'value', scalarValueSpec);
                    createValueDefault = () => ScalarTypeDefaultValue[valueType];
                }

                this.fieldSizeCalculators.set(key, (data: ReadonlyMap<any, any>, cache) => {
                    let size = 0;
                    for (const [entryKey, entryValue] of data) {
                        const bodySize =
                            keySizeCalculator(entryKey, cache) +
                            valueSizeCalculator(entryValue, cache);
                        size += spec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                    }
                    return size;
                });
                this.fieldSerializers.set(key, (data: ReadonlyMap<any, any>, writer, cache) => {
                    for (const [entryKey, entryValue] of data) {
                        const bodySize =
                            keySizeCalculator(entryKey, cache) +
                            valueSizeCalculator(entryValue, cache);
                        writer.writeVarint(spec[kTag]);
                        writer.writeVarint(bodySize);
                        keySerializer(entryKey, writer, cache);
                        valueSerializer(entryValue, writer, cache);
                    }
                });
                if (spec.optional) {
                    this.fieldDefaultValues.push([key, undefined]);
                } else {
                    this.fieldDefaultValues.push([key, () => new Map()]);
                }
                this.fieldDeserializers.set(spec.fieldNumber, (draft, reader) => {
                    const length = reader.readVarint();
                    const offset = reader.offset;
                    const entryDraft = {
                        key: ScalarTypeDefaultValue[keyType],
                        value: createValueDefault(),
                    };

                    while (reader.offset < offset + length) {
                        const { fieldNumber, wireType } = reader.readTag();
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
                const messageType = type;
                let modelOrLazy: ProtoModel | undefined;
                function resolveModel() {
                    if (modelOrLazy === undefined) {
                        if (typeof messageType === 'function') {
                            const modelOrMessage = messageType();
                            if (modelOrMessage instanceof ProtoMessage) {
                                modelOrLazy = modelOrMessage.model;
                            } else {
                                modelOrLazy = modelOrMessage;
                            }
                        } else if (messageType instanceof ProtoMessage) {
                            modelOrLazy = messageType.model;
                        } else {
                            modelOrLazy = messageType;
                        }
                    }
                    return modelOrLazy!;
                }
                if (spec.repeated) {
                    this.fieldSizeCalculators.set(key, (data, cache) => {
                        let size = spec[kTagLength] * data.length;
                        const message = ProtoMessage.of(resolveModel());
                        for (const item of data) {
                            const bodySize = message.calculateSerializedSize(item, cache);
                            cache.set(item, bodySize);
                            size += SizeOf.varint32(bodySize) + bodySize;
                        }
                        return size;
                    });
                    this.fieldSerializers.set(key, (data, writer, cache) => {
                        const message = ProtoMessage.of(resolveModel());
                        for (const item of data) {
                            const bodySize = cache.get(item)!;
                            writer.writeVarint(spec[kTag]);
                            writer.writeVarint(bodySize);
                            message.write(item, writer, cache);
                        }
                    });
                    this.fieldDefaultValues.push([key, () => []]);
                    this.fieldDeserializers.set(spec.fieldNumber, (draft, reader) => {
                        const message = ProtoMessage.of(resolveModel());
                        const item = message.createDraft();
                        const length = reader.readVarint();
                        const offset = reader.offset;
                        message.read(item, reader, offset + length);
                        draft[key].push(item);
                    });
                } else {
                    this.fieldSizeCalculators.set(key, (data, cache) => {
                        const message = ProtoMessage.of(resolveModel());
                        const bodySize = message.calculateSerializedSize(data, cache);
                        return spec[kTagLength] + SizeOf.varint32(bodySize) + bodySize;
                    });
                    this.fieldSerializers.set(key, (data, writer, cache) => {
                        const message = ProtoMessage.of(resolveModel());
                        const bodySize = cache.get(data)!;
                        writer.writeVarint(spec[kTag]);
                        writer.writeVarint(bodySize);
                        message.write(data, writer, cache);
                    });
                    if (spec.optional) {
                        this.fieldDefaultValues.push([key, undefined]);
                    } else {
                        this.fieldDefaultValues.push([key, () => {
                            const message = ProtoMessage.of(resolveModel());
                            return message.createDraft();
                        }]);
                    }
                    this.fieldDeserializers.set(spec.fieldNumber, (draft, reader) => {
                        const message = ProtoMessage.of(resolveModel());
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
                this.fieldSizeCalculators.set(key, compileScalarSizeCalculator(scalarType, scalarSpec));
                this.fieldSerializers.set(key, compileScalarSerializer(scalarType, scalarSpec));
                if (spec.repeated) {
                    this.fieldDefaultValues.push([key, () => []]);
                } else if (spec.optional) {
                    this.fieldDefaultValues.push([key, undefined]);
                } else {
                    this.fieldDefaultValues.push([key, ScalarTypeDefaultValue[scalarType]]);
                }
                this.fieldDeserializers.set(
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

    private calculateSerializedSize(message: InferProtoModelInput<T>, cache: WeakMap<object, number>): number {
        let size = 0;
        for (const key in message) {
            const value = message[key];
            if (value === undefined) {
                continue;
            }
            const calculator = this.fieldSizeCalculators.get(key)!;
            const addSize = calculator(value, cache);
            size += addSize;
        }
        cache.set(message, size);
        return size;
    }

    private write(message: InferProtoModelInput<T>, writer: CodedWriter, cache: WeakMap<object, number>) {
        for (const key in message) {
            const value = message[key];
            if (value === undefined) {
                continue;
            }
            const serializer = this.fieldSerializers.get(key)!;
            serializer(
                // @ts-expect-error
                value,
                writer,
                cache
            );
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
        while (reader.offset < limit) {
            const { fieldNumber, wireType } = reader.readTag();
            if (!this.fieldDeserializers.has(fieldNumber)) {
                reader.skip(wireType);
                continue;
            }
            const deserializer = this.fieldDeserializers.get(fieldNumber)!;
            deserializer(draft, reader, wireType);
        }
    }

    encode(message: InferProtoModelInput<T>): Buffer {
        const cache = new WeakMap<object, number>();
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
