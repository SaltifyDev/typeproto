export class CodedWriter {
    private buffer: Buffer;
    private offset: number;

    constructor(size: number) {
        this.buffer = Buffer.allocUnsafe(size);
        this.offset = 0;
    }

    writeRawByte(value: number): void {
        this.buffer[this.offset++] = value;
    }

    writeRawBytes(bytes: Buffer): void {
        bytes.copy(this.buffer, this.offset);
        this.offset += bytes.length;
    }

    writeUtf8String(value: string, byteLength: number): void {
        if (byteLength > 0) {
            this.buffer.write(value, this.offset, byteLength, 'utf8');
            this.offset += byteLength;
        }
    }

    writeVarint(value: number): void {
        while (value > 0x7f) {
            this.writeRawByte((value & 0x7f) | 0x80);
            value >>>= 7;
        }
        this.writeRawByte(value & 0x7f);
    }

    writeBigVarint(value: bigint): void {
        while (value > BigInt(0x7f)) {
            this.writeRawByte(Number((value & BigInt(0x7f)) | BigInt(0x80)));
            value >>= BigInt(7);
        }
        this.writeRawByte(Number(value & BigInt(0x7f)));
    }

    writeFixed32(value: number): void {
        this.buffer.writeUInt32LE(value, this.offset);
        this.offset += 4;
    }

    writeFixed64(value: bigint): void {
        const low = Number(value & BigInt(0xffffffff));
        const high = Number((value >> BigInt(32)) & BigInt(0xffffffff));
        this.writeFixed32(low);
        this.writeFixed32(high);
    }

    writeFloat(value: number): void {
        this.buffer.writeFloatLE(value, this.offset);
        this.offset += 4;
    }

    writeDouble(value: number): void {
        this.buffer.writeDoubleLE(value, this.offset);
        this.offset += 8;
    }

    build(): Buffer {
        return this.buffer;
    }
}
