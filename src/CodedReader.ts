import { WireType } from './WireType';

export class CodedReader {
    private buffer: Buffer;
    offset: number;
    length: number;

    constructor(buffer: Buffer) {
        this.buffer = buffer;
        this.offset = 0;
        this.length = buffer.length;
    }

    readByte(): number {
        return this.buffer[this.offset++];
    }

    readBytes(length: number): Buffer {
        const bytes = this.buffer.subarray(this.offset, this.offset + length);
        this.offset += length;
        return bytes;
    }

    readString(length: number): string {
        if (length === 0) {
            return '';
        }
        const start = this.offset;
        const end = start + length;
        this.offset = end;
        return this.buffer.toString('utf8', start, end);
    }

    readVarint(): number {
        const byte = this.buffer[this.offset++];
        if (byte < 0x80) {
            return byte;
        }
        return this.readVarintSlow(byte);
    }

    private readVarintSlow(firstByte: number): number {
        const buf = this.buffer;
        let offset = this.offset;
        let result = firstByte & 0x7f;
        let byte = buf[offset++];
        if (byte < 0x80) {
            this.offset = offset;
            return result | (byte << 7);
        }
        result |= (byte & 0x7f) << 7;
        let shift = 14;
        while (shift < 32) {
            byte = buf[offset++];
            result |= (byte & 0x7f) << shift;
            if (byte < 0x80) {
                this.offset = offset;
                return result >>> 0;
            }
            shift += 7;
        }
        while (buf[offset++] >= 0x80) {}
        this.offset = offset;
        return result >>> 0;
    }

    readVarintToBigint(): bigint {
        const byte = this.buffer[this.offset++];
        if (byte < 0x80) {
            return BigInt(byte);
        }
        return this.readVarintToBigintSlow(byte);
    }

    private readVarintToBigintSlow(firstByte: number): bigint {
        const buf = this.buffer;
        let offset = this.offset;
        let lo = firstByte & 0x7f;
        let byte: number;
        let shift = 7;
        while (shift < 28) {
            byte = buf[offset++];
            lo |= (byte & 0x7f) << shift;
            if (byte < 0x80) {
                this.offset = offset;
                return BigInt(lo >>> 0);
            }
            shift += 7;
        }
        byte = buf[offset++];
        lo |= (byte & 0x0f) << 28;
        let hi = (byte & 0x70) >>> 4;
        if (byte < 0x80) {
            this.offset = offset;
            return BigInt(lo >>> 0) | (BigInt(hi) << 32n);
        }
        shift = 3;
        while (true) {
            byte = buf[offset++];
            hi |= (byte & 0x7f) << shift;
            if (byte < 0x80) {
                this.offset = offset;
                return BigInt(lo >>> 0) | (BigInt(hi >>> 0) << 32n);
            }
            shift += 7;
        }
    }

    readFixed32(): number {
        const buf = this.buffer;
        const offset = this.offset;
        this.offset = offset + 4;
        return (
            buf[offset] |
            (buf[offset + 1] << 8) |
            (buf[offset + 2] << 16) |
            (buf[offset + 3] << 24)
        ) >>> 0;
    }

    readSFixed32(): number {
        const buf = this.buffer;
        const offset = this.offset;
        this.offset = offset + 4;
        return (
            buf[offset] |
            (buf[offset + 1] << 8) |
            (buf[offset + 2] << 16) |
            (buf[offset + 3] << 24)
        );
    }

    readFixed64(): bigint {
        const value = this.buffer.readBigUInt64LE(this.offset);
        this.offset += 8;
        return value;
    }

    readSFixed64(): bigint {
        const value = this.buffer.readBigInt64LE(this.offset);
        this.offset += 8;
        return value;
    }

    readFloat(): number {
        const value = this.buffer.readFloatLE(this.offset);
        this.offset += 4;
        return value;
    }

    readDouble(): number {
        const value = this.buffer.readDoubleLE(this.offset);
        this.offset += 8;
        return value;
    }

    readPackedUInt32(target: number[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            const byte = buf[offset++];
            if (byte < 0x80) {
                target.push(byte);
            } else {
                this.offset = offset;
                target.push(this.readVarintSlow(byte));
                offset = this.offset;
            }
        }
        this.offset = offset;
    }

    readPackedInt32(target: number[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            const byte = buf[offset++];
            if (byte < 0x80) {
                target.push(byte);
            } else {
                this.offset = offset;
                target.push(this.readVarintSlow(byte) | 0);
                offset = this.offset;
            }
        }
        this.offset = offset;
    }

    readPackedSInt32(target: number[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            const byte = buf[offset++];
            if (byte < 0x80) {
                target.push((byte >>> 1) ^ -(byte & 1));
            } else {
                this.offset = offset;
                const v = this.readVarintSlow(byte);
                target.push((v >>> 1) ^ -(v & 1));
                offset = this.offset;
            }
        }
        this.offset = offset;
    }

    readPackedBool(target: boolean[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            const byte = buf[offset++];
            if (byte < 0x80) {
                target.push(byte !== 0);
            } else {
                this.offset = offset;
                target.push(this.readVarintSlow(byte) !== 0);
                offset = this.offset;
            }
        }
        this.offset = offset;
    }

    readPackedFixed32(target: number[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            target.push(
                (buf[offset] |
                    (buf[offset + 1] << 8) |
                    (buf[offset + 2] << 16) |
                    (buf[offset + 3] << 24)) >>> 0
            );
            offset += 4;
        }
        this.offset = offset;
    }

    readPackedSFixed32(target: number[]): void {
        const length = this.readVarint();
        const buf = this.buffer;
        let offset = this.offset;
        const endOffset = offset + length;
        while (offset < endOffset) {
            target.push(
                buf[offset] |
                (buf[offset + 1] << 8) |
                (buf[offset + 2] << 16) |
                (buf[offset + 3] << 24)
            );
            offset += 4;
        }
        this.offset = offset;
    }

    skip(wireType: WireType): void {
        if (wireType === WireType.Varint) {
            const buf = this.buffer;
            let offset = this.offset;
            while (buf[offset++] >= 0x80) {}
            this.offset = offset;
        } else if (wireType === WireType.Fixed64) {
            this.offset += 8;
        } else if (wireType === WireType.Fixed32) {
            this.offset += 4;
        } else if (wireType === WireType.LengthDelimited) {
            const length = this.readVarint();
            this.offset += length;
        }
    }
}
