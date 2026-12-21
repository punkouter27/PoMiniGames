// scripts/ml/onnxEmit.mjs — Canonical dependency-free ONNX opset-13 protobuf ModelProto writer.
// Supports linear (Gemm transB=1), Relu, Tanh, Sigmoid, and optional trailing Softmax.

function writeVarint(out, n) {
    let v = BigInt(n);
    while (v >= 0x80n) {
        out.push(Number((v & 0x7Fn) | 0x80n));
        v >>= 7n;
    }
    out.push(Number(v));
}

function writeKey(out, field, wire) {
    writeVarint(out, (field << 3) | wire);
}

function writeBytes(out, field, bytes) {
    writeKey(out, field, 2);
    writeVarint(out, bytes.length);
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i]);
}

function writeString(out, field, str) {
    writeBytes(out, field, Buffer.from(str, 'utf8'));
}

function writeInt64(out, field, val) {
    writeKey(out, field, 0);
    writeVarint(out, val);
}

function encodeTensorProto(name, dims, floatValues) {
    const out = [];
    for (const d of dims) writeInt64(out, 1, d);
    writeInt64(out, 2, 1); // FLOAT = 1
    writeString(out, 8, name);
    const raw = Buffer.allocUnsafe(floatValues.length * 4);
    for (let i = 0; i < floatValues.length; i++) raw.writeFloatLE(floatValues[i], i * 4);
    writeBytes(out, 9, raw);
    return Uint8Array.from(out);
}

function encodeValueInfo(name, dims) {
    const shape = [];
    for (const d of dims) {
        const dimProto = [];
        if (typeof d === 'string') writeString(dimProto, 2, d); // dim_param
        else writeInt64(dimProto, 1, d); // dim_value
        writeBytes(shape, 1, Uint8Array.from(dimProto));
    }
    const tensorType = [];
    writeInt64(tensorType, 1, 1); // FLOAT
    writeBytes(tensorType, 2, Uint8Array.from(shape));
    const typeProto = [];
    writeBytes(typeProto, 1, Uint8Array.from(tensorType));
    const vi = [];
    writeString(vi, 1, name);
    writeBytes(vi, 2, Uint8Array.from(typeProto));
    return Uint8Array.from(vi);
}

function encodeAttrInt(name, val) {
    const out = [];
    writeString(out, 1, name);
    writeInt64(out, 3, val);
    writeInt64(out, 20, 2); // INT
    return Uint8Array.from(out);
}

function encodeNode(opType, inputs, outputs, attrs = [], name = '') {
    const out = [];
    for (const inp of inputs) writeString(out, 1, inp);
    for (const oup of outputs) writeString(out, 2, oup);
    if (name) writeString(out, 3, name);
    writeString(out, 4, opType);
    for (const a of attrs) writeBytes(out, 5, a);
    return Uint8Array.from(out);
}

/**
 * Emits a valid ONNX opset-13 ModelProto Uint8Array from an MLP spec.
 * @param {{layers:Array<{inDim:number,outDim:number,weights:Float32Array|Int8Array,scale?:number,bias:Float32Array,activation?:string}>}} spec
 * @param {{inputName?:string, outputName?:string, trailingSoftmax?:boolean, graphName?:string}} [opts]
 */
export function emitOnnxMlp(spec, opts = {}) {
    const inputName = opts.inputName ?? 'obs';
    const outputName = opts.outputName ?? 'action';
    const graphName = opts.graphName ?? 'pominigames_mlp';
    const graph = [];
    const inDim0 = spec.layers[0].inDim;
    const outDimLast = spec.layers[spec.layers.length - 1].outDim;

    let prev = inputName;
    const initializers = [];
    const nodes = [];

    spec.layers.forEach((l, idx) => {
        const wName = `W${idx}`;
        const bName = `B${idx}`;
        const scale = l.scale ?? 1.0;
        const fWeights = new Float32Array(l.weights.length);
        for (let i = 0; i < l.weights.length; i++) fWeights[i] = l.weights[i] * scale;

        initializers.push(encodeTensorProto(wName, [l.outDim, l.inDim], fWeights));
        initializers.push(encodeTensorProto(bName, [l.outDim], l.bias));

        const isLast = idx === spec.layers.length - 1;
        const act = l.activation ?? 'linear';
        const needsAct = act === 'relu' || act === 'tanh' || act === 'sigmoid';
        const gemmOut = isLast && !needsAct && !opts.trailingSoftmax ? outputName : `g${idx}`;
        nodes.push(encodeNode('Gemm', [prev, wName, bName], [gemmOut], [encodeAttrInt('transB', 1)]));
        prev = gemmOut;

        if (needsAct) {
            const op = act === 'relu' ? 'Relu' : act === 'tanh' ? 'Tanh' : 'Sigmoid';
            const actOut = isLast && !opts.trailingSoftmax ? outputName : `a${idx}`;
            nodes.push(encodeNode(op, [prev], [actOut]));
            prev = actOut;
        }
    });

    if (opts.trailingSoftmax) {
        nodes.push(encodeNode('Softmax', [prev], [outputName], [encodeAttrInt('axis', 1)]));
    }

    for (const n of nodes) writeBytes(graph, 1, n);
    writeString(graph, 2, graphName);
    for (const init of initializers) writeBytes(graph, 5, init);
    writeBytes(graph, 11, encodeValueInfo(inputName, [1, inDim0]));
    writeBytes(graph, 12, encodeValueInfo(outputName, [1, outDimLast]));

    const opset = [];
    writeString(opset, 1, '');
    writeInt64(opset, 2, 13);

    const model = [];
    writeInt64(model, 1, 7); // ir_version
    writeString(model, 2, 'PoMiniGames.ml');
    writeBytes(model, 7, Uint8Array.from(graph));
    writeBytes(model, 8, Uint8Array.from(opset));
    return Uint8Array.from(model);
}

/**
 * Dual-head board-game ONNX opset-13 writer (consolidated from scripts/boardai/onnx.mjs).
 * Graph: board [N, inputs] -> Gemm(transB=0)+Relu hidden layers -> policy_logits [N, outputs]
 * and value [N, 1] (Gemm + Tanh). params: W1 b1 W2 b2 ... Wp bp Wv bv as Float32Arrays, W as [in][out].
 */
export async function encodeBoardAiOnnx({ inputs, hidden, outputs, params }) {
    const sizes = [inputs, ...hidden];
    const nodes = [];
    const initializers = [];
    let prev = 'board';

    hidden.forEach((h, i) => {
        const k = i + 1;
        initializers.push(encodeTensorProto(`W${k}`, [sizes[i], h], params[`W${k}`]));
        initializers.push(encodeTensorProto(`b${k}`, [h], params[`b${k}`]));
        nodes.push(encodeNode('Gemm', [prev, `W${k}`, `b${k}`], [`z${k}`], [], `gemm${k}`));
        nodes.push(encodeNode('Relu', [`z${k}`], [`h${k}`], [], `relu${k}`));
        prev = `h${k}`;
    });

    const last = hidden[hidden.length - 1];
    initializers.push(encodeTensorProto('Wp', [last, outputs], params.Wp));
    initializers.push(encodeTensorProto('bp', [outputs], params.bp));
    initializers.push(encodeTensorProto('Wv', [last, 1], params.Wv));
    initializers.push(encodeTensorProto('bv', [1], params.bv));
    nodes.push(encodeNode('Gemm', [prev, 'Wp', 'bp'], ['policy_logits'], [], 'policy'));
    nodes.push(encodeNode('Gemm', [prev, 'Wv', 'bv'], ['value_raw'], [], 'valueGemm'));
    nodes.push(encodeNode('Tanh', ['value_raw'], ['value'], [], 'valueTanh'));

    const graph = [];
    for (const n of nodes) writeBytes(graph, 1, n);
    writeString(graph, 2, 'boardai');
    for (const init of initializers) writeBytes(graph, 5, init);
    writeBytes(graph, 11, encodeValueInfo('board', ['N', inputs]));
    writeBytes(graph, 12, encodeValueInfo('policy_logits', ['N', outputs]));
    writeBytes(graph, 12, encodeValueInfo('value', ['N', 1]));

    const opset = [];
    writeString(opset, 1, '');
    writeInt64(opset, 2, 13);

    const model = [];
    writeInt64(model, 1, 8); // ir_version
    writeString(model, 2, 'pominigames-boardai');
    writeString(model, 3, '1');
    writeBytes(model, 7, Uint8Array.from(graph));
    writeBytes(model, 8, Uint8Array.from(opset));
    return Buffer.from(model);
}

/** Runs a board-AI ONNX file in onnxruntime-node and returns the worst absolute error vs `reference(x)`. */
export async function checkBoardAiOnnx(file, inputs, reference) {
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
