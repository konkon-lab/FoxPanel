// 由 scripts/gen-xr-protocol.ts 从 src/shared/xr-protocol.fbs 生成(flatc 25.9.23)，请勿手动修改。
// schema sha256: 8513fd30600f7117bf377d0b063a1967cbd0fc4b57ee4e5db4feec3f0460eb5f
/* eslint-disable */

import * as flatbuffers from 'flatbuffers';

export class ActionSet {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):ActionSet {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsActionSet(bb:flatbuffers.ByteBuffer, obj?:ActionSet):ActionSet {
  return (obj || new ActionSet()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsActionSet(bb:flatbuffers.ByteBuffer, obj?:ActionSet):ActionSet {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new ActionSet()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

name():string|null
name(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
name(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

block():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

static startActionSet(builder:flatbuffers.Builder) {
  builder.startObject(2);
}

static addName(builder:flatbuffers.Builder, nameOffset:flatbuffers.Offset) {
  builder.addFieldOffset(0, nameOffset, 0);
}

static addBlock(builder:flatbuffers.Builder, block:boolean) {
  builder.addFieldInt8(1, +block, +false);
}

static endActionSet(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

static createActionSet(builder:flatbuffers.Builder, nameOffset:flatbuffers.Offset, block:boolean):flatbuffers.Offset {
  ActionSet.startActionSet(builder);
  ActionSet.addName(builder, nameOffset);
  ActionSet.addBlock(builder, block);
  return ActionSet.endActionSet(builder);
}
}

export class ActionValue {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):ActionValue {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

bound():boolean {
  return !!this.bb!.readInt8(this.bb_pos);
}

down():boolean {
  return !!this.bb!.readInt8(this.bb_pos + 1);
}

changed():boolean {
  return !!this.bb!.readInt8(this.bb_pos + 2);
}

x():number {
  return this.bb!.readFloat32(this.bb_pos + 4);
}

y():number {
  return this.bb!.readFloat32(this.bb_pos + 8);
}

origin():number {
  return this.bb!.readUint32(this.bb_pos + 12);
}

static sizeOf():number {
  return 16;
}

static createActionValue(builder:flatbuffers.Builder, bound: boolean, down: boolean, changed: boolean, x: number, y: number, origin: number):flatbuffers.Offset {
  builder.prep(4, 16);
  builder.writeInt32(origin);
  builder.writeFloat32(y);
  builder.writeFloat32(x);
  builder.pad(1);
  builder.writeInt8(Number(Boolean(changed)));
  builder.writeInt8(Number(Boolean(down)));
  builder.writeInt8(Number(Boolean(bound)));
  return builder.offset();
}

}

export class Action {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Action {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsAction(bb:flatbuffers.ByteBuffer, obj?:Action):Action {
  return (obj || new Action()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsAction(bb:flatbuffers.ByteBuffer, obj?:Action):Action {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Action()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

name():string|null
name(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
name(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

left(obj?:ActionValue):ActionValue|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? (obj || new ActionValue()).__init(this.bb_pos + offset, this.bb!) : null;
}

right(obj?:ActionValue):ActionValue|null {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? (obj || new ActionValue()).__init(this.bb_pos + offset, this.bb!) : null;
}

static startAction(builder:flatbuffers.Builder) {
  builder.startObject(3);
}

static addName(builder:flatbuffers.Builder, nameOffset:flatbuffers.Offset) {
  builder.addFieldOffset(0, nameOffset, 0);
}

static addLeft(builder:flatbuffers.Builder, leftOffset:flatbuffers.Offset) {
  builder.addFieldStruct(1, leftOffset, 0);
}

static addRight(builder:flatbuffers.Builder, rightOffset:flatbuffers.Offset) {
  builder.addFieldStruct(2, rightOffset, 0);
}

static endAction(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Bounds {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Bounds {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

left():number {
  return this.bb!.readFloat32(this.bb_pos);
}

top():number {
  return this.bb!.readFloat32(this.bb_pos + 4);
}

right():number {
  return this.bb!.readFloat32(this.bb_pos + 8);
}

bottom():number {
  return this.bb!.readFloat32(this.bb_pos + 12);
}

static sizeOf():number {
  return 16;
}

static createBounds(builder:flatbuffers.Builder, left: number, top: number, right: number, bottom: number):flatbuffers.Offset {
  builder.prep(4, 16);
  builder.writeFloat32(bottom);
  builder.writeFloat32(right);
  builder.writeFloat32(top);
  builder.writeFloat32(left);
  return builder.offset();
}

}

export class Box {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Box {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

left():number {
  return this.bb!.readUint32(this.bb_pos);
}

top():number {
  return this.bb!.readUint32(this.bb_pos + 4);
}

right():number {
  return this.bb!.readUint32(this.bb_pos + 8);
}

bottom():number {
  return this.bb!.readUint32(this.bb_pos + 12);
}

static sizeOf():number {
  return 16;
}

static createBox(builder:flatbuffers.Builder, left: number, top: number, right: number, bottom: number):flatbuffers.Offset {
  builder.prep(4, 16);
  builder.writeInt32(bottom);
  builder.writeInt32(right);
  builder.writeInt32(top);
  builder.writeInt32(left);
  return builder.offset();
}

}

export class Command {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Command {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsCommand(bb:flatbuffers.ByteBuffer, obj?:Command):Command {
  return (obj || new Command()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsCommand(bb:flatbuffers.ByteBuffer, obj?:Command):Command {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Command()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

kind():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

request():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

name():string|null
name(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
name(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

width():number {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

height():number {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

pixels(index: number):number|null {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? this.bb!.readUint8(this.bb!.__vector(this.bb_pos + offset) + index) : 0;
}

pixelsLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

pixelsArray():Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? new Uint8Array(this.bb!.bytes().buffer, this.bb!.bytes().byteOffset + this.bb!.__vector(this.bb_pos + offset), this.bb!.__vector_len(this.bb_pos + offset)) : null;
}

hand():number {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

seconds():number {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

strength():number {
  const offset = this.bb!.__offset(this.bb_pos, 20);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

source(obj?:Vec3):Vec3|null {
  const offset = this.bb!.__offset(this.bb_pos, 22);
  return offset ? (obj || new Vec3()).__init(this.bb_pos + offset, this.bb!) : null;
}

dir(obj?:Vec3):Vec3|null {
  const offset = this.bb!.__offset(this.bb_pos, 24);
  return offset ? (obj || new Vec3()).__init(this.bb_pos + offset, this.bb!) : null;
}

space():number {
  const offset = this.bb!.__offset(this.bb_pos, 26);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

room(obj?:Room):Room|null {
  const offset = this.bb!.__offset(this.bb_pos, 28);
  return offset ? (obj || new Room()).__init(this.bb!.__indirect(this.bb_pos + offset), this.bb!) : null;
}

eye():number {
  const offset = this.bb!.__offset(this.bb_pos, 30);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

box(obj?:Box):Box|null {
  const offset = this.bb!.__offset(this.bb_pos, 32);
  return offset ? (obj || new Box()).__init(this.bb_pos + offset, this.bb!) : null;
}

static startCommand(builder:flatbuffers.Builder) {
  builder.startObject(15);
}

static addKind(builder:flatbuffers.Builder, kind:number) {
  builder.addFieldInt8(0, kind, 0);
}

static addRequest(builder:flatbuffers.Builder, request:number) {
  builder.addFieldInt32(1, request, 0);
}

static addName(builder:flatbuffers.Builder, nameOffset:flatbuffers.Offset) {
  builder.addFieldOffset(2, nameOffset, 0);
}

static addWidth(builder:flatbuffers.Builder, width:number) {
  builder.addFieldInt32(3, width, 0);
}

static addHeight(builder:flatbuffers.Builder, height:number) {
  builder.addFieldInt32(4, height, 0);
}

static addPixels(builder:flatbuffers.Builder, pixelsOffset:flatbuffers.Offset) {
  builder.addFieldOffset(5, pixelsOffset, 0);
}

static createPixelsVector(builder:flatbuffers.Builder, data:number[]|Uint8Array):flatbuffers.Offset {
  builder.startVector(1, data.length, 1);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addInt8(data[i]!);
  }
  return builder.endVector();
}

static startPixelsVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(1, numElems, 1);
}

static addHand(builder:flatbuffers.Builder, hand:number) {
  builder.addFieldInt8(6, hand, 0);
}

static addSeconds(builder:flatbuffers.Builder, seconds:number) {
  builder.addFieldFloat32(7, seconds, 0.0);
}

static addStrength(builder:flatbuffers.Builder, strength:number) {
  builder.addFieldFloat32(8, strength, 0.0);
}

static addSource(builder:flatbuffers.Builder, sourceOffset:flatbuffers.Offset) {
  builder.addFieldStruct(9, sourceOffset, 0);
}

static addDir(builder:flatbuffers.Builder, dirOffset:flatbuffers.Offset) {
  builder.addFieldStruct(10, dirOffset, 0);
}

static addSpace(builder:flatbuffers.Builder, space:number) {
  builder.addFieldInt8(11, space, 0);
}

static addRoom(builder:flatbuffers.Builder, roomOffset:flatbuffers.Offset) {
  builder.addFieldOffset(12, roomOffset, 0);
}

static addEye(builder:flatbuffers.Builder, eye:number) {
  builder.addFieldInt8(13, eye, 0);
}

static addBox(builder:flatbuffers.Builder, boxOffset:flatbuffers.Offset) {
  builder.addFieldStruct(14, boxOffset, 0);
}

static endCommand(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Controller {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Controller {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsController(bb:flatbuffers.ByteBuffer, obj?:Controller):Controller {
  return (obj || new Controller()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsController(bb:flatbuffers.ByteBuffer, obj?:Controller):Controller {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Controller()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

hand():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

index():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.readInt32(this.bb_pos + offset) : 0;
}

model():string|null
model(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
model(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

hasTip():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

tip(obj?:Mat34):Mat34|null {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? (obj || new Mat34()).__init(this.bb_pos + offset, this.bb!) : null;
}

static startController(builder:flatbuffers.Builder) {
  builder.startObject(5);
}

static addHand(builder:flatbuffers.Builder, hand:number) {
  builder.addFieldInt8(0, hand, 0);
}

static addIndex(builder:flatbuffers.Builder, index:number) {
  builder.addFieldInt32(1, index, 0);
}

static addModel(builder:flatbuffers.Builder, modelOffset:flatbuffers.Offset) {
  builder.addFieldOffset(2, modelOffset, 0);
}

static addHasTip(builder:flatbuffers.Builder, hasTip:boolean) {
  builder.addFieldInt8(3, +hasTip, +false);
}

static addTip(builder:flatbuffers.Builder, tipOffset:flatbuffers.Offset) {
  builder.addFieldStruct(4, tipOffset, 0);
}

static endController(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Desired {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Desired {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsDesired(bb:flatbuffers.ByteBuffer, obj?:Desired):Desired {
  return (obj || new Desired()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsDesired(bb:flatbuffers.ByteBuffer, obj?:Desired):Desired {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Desired()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

layers(index: number, obj?:Layer):Layer|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? (obj || new Layer()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

layersLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

sets(index: number, obj?:ActionSet):ActionSet|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? (obj || new ActionSet()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

setsLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

static startDesired(builder:flatbuffers.Builder) {
  builder.startObject(2);
}

static addLayers(builder:flatbuffers.Builder, layersOffset:flatbuffers.Offset) {
  builder.addFieldOffset(0, layersOffset, 0);
}

static createLayersVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startLayersVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static addSets(builder:flatbuffers.Builder, setsOffset:flatbuffers.Offset) {
  builder.addFieldOffset(1, setsOffset, 0);
}

static createSetsVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startSetsVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static endDesired(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

static createDesired(builder:flatbuffers.Builder, layersOffset:flatbuffers.Offset, setsOffset:flatbuffers.Offset):flatbuffers.Offset {
  Desired.startDesired(builder);
  Desired.addLayers(builder, layersOffset);
  Desired.addSets(builder, setsOffset);
  return Desired.endDesired(builder);
}
}

export class Event {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Event {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsEvent(bb:flatbuffers.ByteBuffer, obj?:Event):Event {
  return (obj || new Event()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsEvent(bb:flatbuffers.ByteBuffer, obj?:Event):Event {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Event()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

kind():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

request():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

found():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

u():number {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

v():number {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

point(obj?:Vec3):Vec3|null {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? (obj || new Vec3()).__init(this.bb_pos + offset, this.bb!) : null;
}

room(obj?:Room):Room|null {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? (obj || new Room()).__init(this.bb!.__indirect(this.bb_pos + offset), this.bb!) : null;
}

eye(obj?:EyeInfo):EyeInfo|null {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? (obj || new EyeInfo()).__init(this.bb!.__indirect(this.bb_pos + offset), this.bb!) : null;
}

static startEvent(builder:flatbuffers.Builder) {
  builder.startObject(8);
}

static addKind(builder:flatbuffers.Builder, kind:number) {
  builder.addFieldInt8(0, kind, 0);
}

static addRequest(builder:flatbuffers.Builder, request:number) {
  builder.addFieldInt32(1, request, 0);
}

static addFound(builder:flatbuffers.Builder, found:boolean) {
  builder.addFieldInt8(2, +found, +false);
}

static addU(builder:flatbuffers.Builder, u:number) {
  builder.addFieldFloat32(3, u, 0.0);
}

static addV(builder:flatbuffers.Builder, v:number) {
  builder.addFieldFloat32(4, v, 0.0);
}

static addPoint(builder:flatbuffers.Builder, pointOffset:flatbuffers.Offset) {
  builder.addFieldStruct(5, pointOffset, 0);
}

static addRoom(builder:flatbuffers.Builder, roomOffset:flatbuffers.Offset) {
  builder.addFieldOffset(6, roomOffset, 0);
}

static addEye(builder:flatbuffers.Builder, eyeOffset:flatbuffers.Offset) {
  builder.addFieldOffset(7, eyeOffset, 0);
}

static endEvent(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class EyeInfo {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):EyeInfo {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsEyeInfo(bb:flatbuffers.ByteBuffer, obj?:EyeInfo):EyeInfo {
  return (obj || new EyeInfo()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsEyeInfo(bb:flatbuffers.ByteBuffer, obj?:EyeInfo):EyeInfo {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new EyeInfo()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

eye():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

box(obj?:Box):Box|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? (obj || new Box()).__init(this.bb_pos + offset, this.bb!) : null;
}

width():number {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

height():number {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

handle():bigint {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? this.bb!.readUint64(this.bb_pos + offset) : BigInt('0');
}

bytes():number {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

pitch():number {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

order():number {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

frustumLeft():number {
  const offset = this.bb!.__offset(this.bb_pos, 20);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

frustumRight():number {
  const offset = this.bb!.__offset(this.bb_pos, 22);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

frustumTop():number {
  const offset = this.bb!.__offset(this.bb_pos, 24);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

frustumBottom():number {
  const offset = this.bb!.__offset(this.bb_pos, 26);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

eyeToHead(obj?:Mat34):Mat34|null {
  const offset = this.bb!.__offset(this.bb_pos, 28);
  return offset ? (obj || new Mat34()).__init(this.bb_pos + offset, this.bb!) : null;
}

head(obj?:Pose):Pose|null {
  const offset = this.bb!.__offset(this.bb_pos, 30);
  return offset ? (obj || new Pose()).__init(this.bb_pos + offset, this.bb!) : null;
}

static startEyeInfo(builder:flatbuffers.Builder) {
  builder.startObject(14);
}

static addEye(builder:flatbuffers.Builder, eye:number) {
  builder.addFieldInt8(0, eye, 0);
}

static addBox(builder:flatbuffers.Builder, boxOffset:flatbuffers.Offset) {
  builder.addFieldStruct(1, boxOffset, 0);
}

static addWidth(builder:flatbuffers.Builder, width:number) {
  builder.addFieldInt32(2, width, 0);
}

static addHeight(builder:flatbuffers.Builder, height:number) {
  builder.addFieldInt32(3, height, 0);
}

static addHandle(builder:flatbuffers.Builder, handle:bigint) {
  builder.addFieldInt64(4, handle, BigInt('0'));
}

static addBytes(builder:flatbuffers.Builder, bytes:number) {
  builder.addFieldInt32(5, bytes, 0);
}

static addPitch(builder:flatbuffers.Builder, pitch:number) {
  builder.addFieldInt32(6, pitch, 0);
}

static addOrder(builder:flatbuffers.Builder, order:number) {
  builder.addFieldInt8(7, order, 0);
}

static addFrustumLeft(builder:flatbuffers.Builder, frustumLeft:number) {
  builder.addFieldFloat32(8, frustumLeft, 0.0);
}

static addFrustumRight(builder:flatbuffers.Builder, frustumRight:number) {
  builder.addFieldFloat32(9, frustumRight, 0.0);
}

static addFrustumTop(builder:flatbuffers.Builder, frustumTop:number) {
  builder.addFieldFloat32(10, frustumTop, 0.0);
}

static addFrustumBottom(builder:flatbuffers.Builder, frustumBottom:number) {
  builder.addFieldFloat32(11, frustumBottom, 0.0);
}

static addEyeToHead(builder:flatbuffers.Builder, eyeToHeadOffset:flatbuffers.Offset) {
  builder.addFieldStruct(12, eyeToHeadOffset, 0);
}

static addHead(builder:flatbuffers.Builder, headOffset:flatbuffers.Offset) {
  builder.addFieldStruct(13, headOffset, 0);
}

static endEyeInfo(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Frame {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Frame {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsFrame(bb:flatbuffers.ByteBuffer, obj?:Frame):Frame {
  return (obj || new Frame()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsFrame(bb:flatbuffers.ByteBuffer, obj?:Frame):Frame {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Frame()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

seq():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

time():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.readFloat64(this.bb_pos + offset) : 0.0;
}

hz():number {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

session():number {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

headset():string|null
headset(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
headset(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

dashboard():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

poses(index: number, obj?:SpacePoses):SpacePoses|null {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? (obj || new SpacePoses()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

posesLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

controllers(index: number, obj?:Controller):Controller|null {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? (obj || new Controller()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

controllersLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

actions(index: number, obj?:Action):Action|null {
  const offset = this.bb!.__offset(this.bb_pos, 20);
  return offset ? (obj || new Action()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

actionsLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 20);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

layers(index: number, obj?:LayerState):LayerState|null {
  const offset = this.bb!.__offset(this.bb_pos, 22);
  return offset ? (obj || new LayerState()).__init(this.bb!.__indirect(this.bb!.__vector(this.bb_pos + offset) + index * 4), this.bb!) : null;
}

layersLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 22);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

static startFrame(builder:flatbuffers.Builder) {
  builder.startObject(10);
}

static addSeq(builder:flatbuffers.Builder, seq:number) {
  builder.addFieldInt32(0, seq, 0);
}

static addTime(builder:flatbuffers.Builder, time:number) {
  builder.addFieldFloat64(1, time, 0.0);
}

static addHz(builder:flatbuffers.Builder, hz:number) {
  builder.addFieldFloat32(2, hz, 0.0);
}

static addSession(builder:flatbuffers.Builder, session:number) {
  builder.addFieldInt8(3, session, 0);
}

static addHeadset(builder:flatbuffers.Builder, headsetOffset:flatbuffers.Offset) {
  builder.addFieldOffset(4, headsetOffset, 0);
}

static addDashboard(builder:flatbuffers.Builder, dashboard:boolean) {
  builder.addFieldInt8(5, +dashboard, +false);
}

static addPoses(builder:flatbuffers.Builder, posesOffset:flatbuffers.Offset) {
  builder.addFieldOffset(6, posesOffset, 0);
}

static createPosesVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startPosesVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static addControllers(builder:flatbuffers.Builder, controllersOffset:flatbuffers.Offset) {
  builder.addFieldOffset(7, controllersOffset, 0);
}

static createControllersVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startControllersVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static addActions(builder:flatbuffers.Builder, actionsOffset:flatbuffers.Offset) {
  builder.addFieldOffset(8, actionsOffset, 0);
}

static createActionsVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startActionsVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static addLayers(builder:flatbuffers.Builder, layersOffset:flatbuffers.Offset) {
  builder.addFieldOffset(9, layersOffset, 0);
}

static createLayersVector(builder:flatbuffers.Builder, data:flatbuffers.Offset[]):flatbuffers.Offset {
  builder.startVector(4, data.length, 4);
  for (let i = data.length - 1; i >= 0; i--) {
    builder.addOffset(data[i]!);
  }
  return builder.endVector();
}

static startLayersVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(4, numElems, 4);
}

static endFrame(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

static createFrame(builder:flatbuffers.Builder, seq:number, time:number, hz:number, session:number, headsetOffset:flatbuffers.Offset, dashboard:boolean, posesOffset:flatbuffers.Offset, controllersOffset:flatbuffers.Offset, actionsOffset:flatbuffers.Offset, layersOffset:flatbuffers.Offset):flatbuffers.Offset {
  Frame.startFrame(builder);
  Frame.addSeq(builder, seq);
  Frame.addTime(builder, time);
  Frame.addHz(builder, hz);
  Frame.addSession(builder, session);
  Frame.addHeadset(builder, headsetOffset);
  Frame.addDashboard(builder, dashboard);
  Frame.addPoses(builder, posesOffset);
  Frame.addControllers(builder, controllersOffset);
  Frame.addActions(builder, actionsOffset);
  Frame.addLayers(builder, layersOffset);
  return Frame.endFrame(builder);
}
}

export class LayerState {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):LayerState {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsLayerState(bb:flatbuffers.ByteBuffer, obj?:LayerState):LayerState {
  return (obj || new LayerState()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsLayerState(bb:flatbuffers.ByteBuffer, obj?:LayerState):LayerState {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new LayerState()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

key():string|null
key(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
key(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

width():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

height():number {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

span():number {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

shown():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

repaint():number {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

static startLayerState(builder:flatbuffers.Builder) {
  builder.startObject(6);
}

static addKey(builder:flatbuffers.Builder, keyOffset:flatbuffers.Offset) {
  builder.addFieldOffset(0, keyOffset, 0);
}

static addWidth(builder:flatbuffers.Builder, width:number) {
  builder.addFieldInt32(1, width, 0);
}

static addHeight(builder:flatbuffers.Builder, height:number) {
  builder.addFieldInt32(2, height, 0);
}

static addSpan(builder:flatbuffers.Builder, span:number) {
  builder.addFieldFloat32(3, span, 0.0);
}

static addShown(builder:flatbuffers.Builder, shown:boolean) {
  builder.addFieldInt8(4, +shown, +false);
}

static addRepaint(builder:flatbuffers.Builder, repaint:number) {
  builder.addFieldInt32(5, repaint, 0);
}

static endLayerState(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

static createLayerState(builder:flatbuffers.Builder, keyOffset:flatbuffers.Offset, width:number, height:number, span:number, shown:boolean, repaint:number):flatbuffers.Offset {
  LayerState.startLayerState(builder);
  LayerState.addKey(builder, keyOffset);
  LayerState.addWidth(builder, width);
  LayerState.addHeight(builder, height);
  LayerState.addSpan(builder, span);
  LayerState.addShown(builder, shown);
  LayerState.addRepaint(builder, repaint);
  return LayerState.endLayerState(builder);
}
}

export class Layer {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Layer {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsLayer(bb:flatbuffers.ByteBuffer, obj?:Layer):Layer {
  return (obj || new Layer()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsLayer(bb:flatbuffers.ByteBuffer, obj?:Layer):Layer {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Layer()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

key():string|null
key(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
key(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

name():string|null
name(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
name(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

sourceKind():number {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

source():string|null
source(optionalEncoding:flatbuffers.Encoding):string|Uint8Array|null
source(optionalEncoding?:any):string|Uint8Array|null {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? this.bb!.__string(this.bb_pos + offset, optionalEncoding) : null;
}

hasBounds():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 12);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

bounds(obj?:Bounds):Bounds|null {
  const offset = this.bb!.__offset(this.bb_pos, 14);
  return offset ? (obj || new Bounds()).__init(this.bb_pos + offset, this.bb!) : null;
}

placeKind():number {
  const offset = this.bb!.__offset(this.bb_pos, 16);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

placeTarget():number {
  const offset = this.bb!.__offset(this.bb_pos, 18);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

mat(obj?:Mat34):Mat34|null {
  const offset = this.bb!.__offset(this.bb_pos, 20);
  return offset ? (obj || new Mat34()).__init(this.bb_pos + offset, this.bb!) : null;
}

meters():number {
  const offset = this.bb!.__offset(this.bb_pos, 22);
  return offset ? this.bb!.readFloat32(this.bb_pos + offset) : 0.0;
}

fullWidth():number {
  const offset = this.bb!.__offset(this.bb_pos, 24);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

sort():number {
  const offset = this.bb!.__offset(this.bb_pos, 26);
  return offset ? this.bb!.readUint32(this.bb_pos + offset) : 0;
}

shown():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 28);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

standby():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 30);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

everyFrame():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 32);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

backside():boolean {
  const offset = this.bb!.__offset(this.bb_pos, 34);
  return offset ? !!this.bb!.readInt8(this.bb_pos + offset) : false;
}

static startLayer(builder:flatbuffers.Builder) {
  builder.startObject(16);
}

static addKey(builder:flatbuffers.Builder, keyOffset:flatbuffers.Offset) {
  builder.addFieldOffset(0, keyOffset, 0);
}

static addName(builder:flatbuffers.Builder, nameOffset:flatbuffers.Offset) {
  builder.addFieldOffset(1, nameOffset, 0);
}

static addSourceKind(builder:flatbuffers.Builder, sourceKind:number) {
  builder.addFieldInt8(2, sourceKind, 0);
}

static addSource(builder:flatbuffers.Builder, sourceOffset:flatbuffers.Offset) {
  builder.addFieldOffset(3, sourceOffset, 0);
}

static addHasBounds(builder:flatbuffers.Builder, hasBounds:boolean) {
  builder.addFieldInt8(4, +hasBounds, +false);
}

static addBounds(builder:flatbuffers.Builder, boundsOffset:flatbuffers.Offset) {
  builder.addFieldStruct(5, boundsOffset, 0);
}

static addPlaceKind(builder:flatbuffers.Builder, placeKind:number) {
  builder.addFieldInt8(6, placeKind, 0);
}

static addPlaceTarget(builder:flatbuffers.Builder, placeTarget:number) {
  builder.addFieldInt8(7, placeTarget, 0);
}

static addMat(builder:flatbuffers.Builder, matOffset:flatbuffers.Offset) {
  builder.addFieldStruct(8, matOffset, 0);
}

static addMeters(builder:flatbuffers.Builder, meters:number) {
  builder.addFieldFloat32(9, meters, 0.0);
}

static addFullWidth(builder:flatbuffers.Builder, fullWidth:number) {
  builder.addFieldInt32(10, fullWidth, 0);
}

static addSort(builder:flatbuffers.Builder, sort:number) {
  builder.addFieldInt32(11, sort, 0);
}

static addShown(builder:flatbuffers.Builder, shown:boolean) {
  builder.addFieldInt8(12, +shown, +false);
}

static addStandby(builder:flatbuffers.Builder, standby:boolean) {
  builder.addFieldInt8(13, +standby, +false);
}

static addEveryFrame(builder:flatbuffers.Builder, everyFrame:boolean) {
  builder.addFieldInt8(14, +everyFrame, +false);
}

static addBackside(builder:flatbuffers.Builder, backside:boolean) {
  builder.addFieldInt8(15, +backside, +false);
}

static endLayer(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Mat34 {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Mat34 {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

m(index: number):number|null {
    return this.bb!.readFloat32(this.bb_pos + 0 + index * 4);
}

static sizeOf():number {
  return 48;
}

static createMat34(builder:flatbuffers.Builder, m: number[]|null):flatbuffers.Offset {
  builder.prep(4, 48);

  for (let i = 11; i >= 0; --i) {
    builder.writeFloat32((m?.[i] ?? 0));

  }

  return builder.offset();
}

}

export class Pose {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Pose {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

valid():boolean {
  return !!this.bb!.readInt8(this.bb_pos);
}

mat(obj?:Mat34):Mat34|null {
  return (obj || new Mat34()).__init(this.bb_pos + 4, this.bb!);
}

static sizeOf():number {
  return 52;
}

static createPose(builder:flatbuffers.Builder, valid: boolean, mat_m: number[]|null):flatbuffers.Offset {
  builder.prep(4, 52);
  builder.prep(4, 48);

  for (let i = 11; i >= 0; --i) {
    builder.writeFloat32((mat_m?.[i] ?? 0));

  }

  builder.pad(3);
  builder.writeInt8(Number(Boolean(valid)));
  return builder.offset();
}

}

export class Room {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Room {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsRoom(bb:flatbuffers.ByteBuffer, obj?:Room):Room {
  return (obj || new Room()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsRoom(bb:flatbuffers.ByteBuffer, obj?:Room):Room {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new Room()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

standing(obj?:Mat34):Mat34|null {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? (obj || new Mat34()).__init(this.bb_pos + offset, this.bb!) : null;
}

bounds(index: number, obj?:Vec3):Vec3|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? (obj || new Vec3()).__init(this.bb!.__vector(this.bb_pos + offset) + index * 12, this.bb!) : null;
}

boundsLength():number {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? this.bb!.__vector_len(this.bb_pos + offset) : 0;
}

static startRoom(builder:flatbuffers.Builder) {
  builder.startObject(2);
}

static addStanding(builder:flatbuffers.Builder, standingOffset:flatbuffers.Offset) {
  builder.addFieldStruct(0, standingOffset, 0);
}

static addBounds(builder:flatbuffers.Builder, boundsOffset:flatbuffers.Offset) {
  builder.addFieldOffset(1, boundsOffset, 0);
}

static startBoundsVector(builder:flatbuffers.Builder, numElems:number) {
  builder.startVector(12, numElems, 4);
}

static endRoom(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

static createRoom(builder:flatbuffers.Builder, standingOffset:flatbuffers.Offset, boundsOffset:flatbuffers.Offset):flatbuffers.Offset {
  Room.startRoom(builder);
  Room.addStanding(builder, standingOffset);
  Room.addBounds(builder, boundsOffset);
  return Room.endRoom(builder);
}
}

export class SpacePoses {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):SpacePoses {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

static getRootAsSpacePoses(bb:flatbuffers.ByteBuffer, obj?:SpacePoses):SpacePoses {
  return (obj || new SpacePoses()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

static getSizePrefixedRootAsSpacePoses(bb:flatbuffers.ByteBuffer, obj?:SpacePoses):SpacePoses {
  bb.setPosition(bb.position() + flatbuffers.SIZE_PREFIX_LENGTH);
  return (obj || new SpacePoses()).__init(bb.readInt32(bb.position()) + bb.position(), bb);
}

space():number {
  const offset = this.bb!.__offset(this.bb_pos, 4);
  return offset ? this.bb!.readUint8(this.bb_pos + offset) : 0;
}

head(obj?:Pose):Pose|null {
  const offset = this.bb!.__offset(this.bb_pos, 6);
  return offset ? (obj || new Pose()).__init(this.bb_pos + offset, this.bb!) : null;
}

left(obj?:Pose):Pose|null {
  const offset = this.bb!.__offset(this.bb_pos, 8);
  return offset ? (obj || new Pose()).__init(this.bb_pos + offset, this.bb!) : null;
}

right(obj?:Pose):Pose|null {
  const offset = this.bb!.__offset(this.bb_pos, 10);
  return offset ? (obj || new Pose()).__init(this.bb_pos + offset, this.bb!) : null;
}

static startSpacePoses(builder:flatbuffers.Builder) {
  builder.startObject(4);
}

static addSpace(builder:flatbuffers.Builder, space:number) {
  builder.addFieldInt8(0, space, 0);
}

static addHead(builder:flatbuffers.Builder, headOffset:flatbuffers.Offset) {
  builder.addFieldStruct(1, headOffset, 0);
}

static addLeft(builder:flatbuffers.Builder, leftOffset:flatbuffers.Offset) {
  builder.addFieldStruct(2, leftOffset, 0);
}

static addRight(builder:flatbuffers.Builder, rightOffset:flatbuffers.Offset) {
  builder.addFieldStruct(3, rightOffset, 0);
}

static endSpacePoses(builder:flatbuffers.Builder):flatbuffers.Offset {
  const offset = builder.endObject();
  return offset;
}

}

export class Vec3 {
  bb: flatbuffers.ByteBuffer|null = null;
  bb_pos = 0;
  __init(i:number, bb:flatbuffers.ByteBuffer):Vec3 {
  this.bb_pos = i;
  this.bb = bb;
  return this;
}

x():number {
  return this.bb!.readFloat32(this.bb_pos);
}

y():number {
  return this.bb!.readFloat32(this.bb_pos + 4);
}

z():number {
  return this.bb!.readFloat32(this.bb_pos + 8);
}

static sizeOf():number {
  return 12;
}

static createVec3(builder:flatbuffers.Builder, x: number, y: number, z: number):flatbuffers.Offset {
  builder.prep(4, 12);
  builder.writeFloat32(z);
  builder.writeFloat32(y);
  builder.writeFloat32(x);
  return builder.offset();
}

}
