import type { CodedReader } from './CodedReader';
import { DoubleSize, Fixed64Size, FloatSize } from './Constants';
import { Converter } from './Converter';
import type { ProtoSpec } from './ProtoSpec';
import type { ScalarType } from './ScalarType';

export type ProtoDeserializer = (draft: any, reader: CodedReader) => void;

export const ScalarDeserializerCompiler: {
    [K in ScalarType]: (key: string, spec: ProtoSpec<K, boolean, boolean>) => ProtoDeserializer;
} = {
    double: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readDouble());
        }
        : (draft, reader) => {
            draft[key] = reader.readDouble();
        },

    float: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readFloat());
        }
        : (draft, reader) => {
            draft[key] = reader.readFloat();
        },

    int64: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(Converter.toSigned64(reader.readVarintToBigint()));
        }
        : (draft, reader) => {
            draft[key] = Converter.toSigned64(reader.readVarintToBigint());
        },

    uint64: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readVarintToBigint());
        }
        : (draft, reader) => {
            draft[key] = reader.readVarintToBigint();
        },

    int32: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(Converter.toSigned32(reader.readVarint()));
        }
        : (draft, reader) => {
            draft[key] = Converter.toSigned32(reader.readVarint());
        },

    fixed64: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readFixed64());
        }
        : (draft, reader) => {
            draft[key] = reader.readFixed64();
        },

    fixed32: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readFixed32());
        }
        : (draft, reader) => {
            draft[key] = reader.readFixed32();
        },

    bool: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readVarint() !== 0);
        }
        : (draft, reader) => {
            draft[key] = reader.readVarint() !== 0;
        },

    string: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readString(reader.readVarint()));
        }
        : (draft, reader) => {
            draft[key] = reader.readString(reader.readVarint());
        },

    bytes: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readBytes(reader.readVarint()));
        }
        : (draft, reader) => {
            draft[key] = reader.readBytes(reader.readVarint());
        },

    uint32: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readVarint());
        }
        : (draft, reader) => {
            draft[key] = reader.readVarint();
        },

    sfixed32: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readSFixed32());
        }
        : (draft, reader) => {
            draft[key] = reader.readSFixed32();
        },

    sfixed64: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(reader.readSFixed64());
        }
        : (draft, reader) => {
            draft[key] = reader.readSFixed64();
        },

    sint32: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(Converter.zigzagDecode32(reader.readVarint()));
        }
        : (draft, reader) => {
            draft[key] = Converter.zigzagDecode32(reader.readVarint());
        },

    sint64: (key, spec) => spec.repeated
        ? (draft, reader) => {
            draft[key].push(Converter.zigzagDecode64(reader.readVarintToBigint()));
        }
        : (draft, reader) => {
            draft[key] = Converter.zigzagDecode64(reader.readVarintToBigint());
        },
};

export const PackedScalarDeserializerCompiler: {
    [K in ScalarType]?: (key: string) => ProtoDeserializer;
} = {
    double: (key) => (draft, reader) => {
        const arr = draft[key];
        const count = reader.readVarint() / DoubleSize;
        for (let i = 0; i < count; i++) {
            arr.push(reader.readDouble());
        }
    },

    float: (key) => (draft, reader) => {
        const arr = draft[key];
        const count = reader.readVarint() / FloatSize;
        for (let i = 0; i < count; i++) {
            arr.push(reader.readFloat());
        }
    },

    int64: (key) => (draft, reader) => {
        const arr = draft[key];
        const length = reader.readVarint();
        const endOffset = reader.offset + length;
        while (reader.offset < endOffset) {
            arr.push(Converter.toSigned64(reader.readVarintToBigint()));
        }
    },

    uint64: (key) => (draft, reader) => {
        const arr = draft[key];
        const length = reader.readVarint();
        const endOffset = reader.offset + length;
        while (reader.offset < endOffset) {
            arr.push(reader.readVarintToBigint());
        }
    },

    int32: (key) => (draft, reader) => {
        reader.readPackedInt32(draft[key]);
    },

    fixed64: (key) => (draft, reader) => {
        const arr = draft[key];
        const count = reader.readVarint() / Fixed64Size;
        for (let i = 0; i < count; i++) {
            arr.push(reader.readFixed64());
        }
    },

    fixed32: (key) => (draft, reader) => {
        reader.readPackedFixed32(draft[key]);
    },

    bool: (key) => (draft, reader) => {
        reader.readPackedBool(draft[key]);
    },

    uint32: (key) => (draft, reader) => {
        reader.readPackedUInt32(draft[key]);
    },

    sfixed32: (key) => (draft, reader) => {
        reader.readPackedSFixed32(draft[key]);
    },

    sfixed64: (key) => (draft, reader) => {
        const arr = draft[key];
        const count = reader.readVarint() / Fixed64Size;
        for (let i = 0; i < count; i++) {
            arr.push(reader.readSFixed64());
        }
    },

    sint32: (key) => (draft, reader) => {
        reader.readPackedSInt32(draft[key]);
    },

    sint64: (key) => (draft, reader) => {
        const arr = draft[key];
        const length = reader.readVarint();
        const endOffset = reader.offset + length;
        while (reader.offset < endOffset) {
            arr.push(Converter.zigzagDecode64(reader.readVarintToBigint()));
        }
    },
};
