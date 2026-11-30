// scripts/boardai/onnx.mjs: a minimal ONNX writer (protobufjs) and checker (onnxruntime-node)
// for the board-game nets: Gemm/Relu/Tanh graphs only, no framework needed.
import protobuf from 'protobufjs';

const PROTO = `
syntax = "proto3";
message OperatorSetIdProto { string domain = 1; int64 version = 2; }
message TensorProto { repeated int64 dims = 1; int32 data_type = 2; string name = 8; bytes raw_data = 9; }
message AttributeProto { string name = 1; float f = 2; int64 i = 3; int32 type = 20; }
message NodeProto { repeated string input = 1; repeated string output = 2; string name = 3; string op_type = 4; repeated AttributeProto attribute = 5; }
message Dimension { oneof value { int64 dim_value = 1; string dim_param = 2; } }
message TensorShapeProto { repeated Dimension dim = 1; }
message TensorType { int32 elem_type = 1; TensorShapeProto shape = 2; }
message TypeProto { TensorType tensor_type = 1; }
message ValueInfoProto { string name = 1; TypeProto type = 2; }
message GraphProto { repeated NodeProto node = 1; string name = 2; repeated TensorProto initializer = 5; repeated ValueInfoProto input = 11; repeated ValueInfoProto output = 12; }
message ModelProto { int64 ir_version = 1; string producer_name = 2; string producer_version = 3; GraphProto graph = 7; repeated OperatorSetIdProto opset_import = 8; }
`;
const FLOAT = 1;
const root = protobuf.parse(PROTO).root;
const Model = root.lookupType('ModelProto');

const valueInfo = (name, dims) => ({
  name,
  type: { tensorType: { elemType: FLOAT, shape: { dim: dims.map(d => (typeof d === 'string' ? { dimParam: d } : { dimValue: d })) } } },
});
const tensor = (name, dims, data) => ({ name, dims, dataType: FLOAT, rawData: Buffer.from(data.buffer, data.byteOffset, data.byteLength) });
const node = (opType, input, output, name) => ({ opType, input, output, name });

/**
 * input [N, inputs] -> Gemm+Relu per hidden layer -> policy_logits [N, outputs] (Gemm) and
 * value [N, 1] (Gemm + Tanh). params: W1 b1 W2 b2 ... Wp bp Wv bv as Float32Arrays, W as [in][out].
 */
export async function encodeOnnx({ inputs, hidden, outputs, params }) {
  const sizes = [inputs, ...hidden];
  const nodes = [];
  const init = [];
  let prev = 'board';
  hidden.forEach((h, i) => {
    const k = i + 1;
    init.push(tensor(`W${k}`, [sizes[i], h], params[`W${k}`]), tensor(`b${k}`, [h], params[`b${k}`]));
    nodes.push(node('Gemm', [prev, `W${k}`, `b${k}`], [`z${k}`], `gemm${k}`), node('Relu', [`z${k}`], [`h${k}`], `relu${k}`));
    prev = `h${k}`;
  });
  const last = hidden[hidden.length - 1];
  init.push(tensor('Wp', [last, outputs], params.Wp), tensor('bp', [outputs], params.bp), tensor('Wv', [last, 1], params.Wv), tensor('bv', [1], params.bv));
  nodes.push(node('Gemm', [prev, 'Wp', 'bp'], ['policy_logits'], 'policy'), node('Gemm', [prev, 'Wv', 'bv'], ['value_raw'], 'valueGemm'), node('Tanh', ['value_raw'], ['value'], 'valueTanh'));
  const model = {
    irVersion: 8, producerName: 'pominigames-boardai', producerVersion: '1',
    opsetImport: [{ domain: '', version: 13 }],
    graph: { name: 'boardai', node: nodes, initializer: init, input: [valueInfo('board', ['N', inputs])], output: [valueInfo('policy_logits', ['N', outputs]), valueInfo('value', ['N', 1])] },
  };
  const err = Model.verify(model);
  if (err) throw new Error(err);
  return Buffer.from(Model.encode(Model.create(model)).finish());
}

/** Runs the file in onnxruntime-node on `inputs` and returns the largest difference from `reference(x)`. */
export async function checkOnnx(file, inputs, reference) {
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(file);
  const width = inputs[0].length;
  const flat = new Float32Array(inputs.length * width);
  inputs.forEach((x, i) => flat.set(x, i * width));
  const out = await session.run({ board: new ort.Tensor('float32', flat, [inputs.length, width]) });
  let worst = 0;
  inputs.forEach((x, i) => {
    const ref = reference(x);
    ref.logits.forEach((l, c) => { worst = Math.max(worst, Math.abs(l - out.policy_logits.data[i * ref.logits.length + c])); });
    worst = Math.max(worst, Math.abs(ref.value - out.value.data[i]));
  });
  return worst;
}
