# Stores the large weights of an ONNX model in 8 bits (one scale per output channel) or 16 bits,
# and adds Cast / Mul nodes that turn them back into 32-bit weights. ONNX Runtime folds those
# nodes when it loads the model, so the model runs as before but the file is 4x (or 2x) smaller.
#
# Keep the output as .onnx: converting it to .ort folds the weights back to 32 bits.
#
# The face-match model is insightface's w600k_r50.onnx (from buffalo_l.zip, release v0.7):
#   python3 scripts/compress-face-model.py w600k_r50.onnx arcface_int8.onnx int8
# Needs: pip install onnx numpy
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

src, dst, mode = sys.argv[1], sys.argv[2], sys.argv[3]
if mode not in ("int8", "fp16"):
    sys.exit("mode must be int8 or fp16")

model = onnx.load(src)
graph = model.graph

# Older exports also list the weights as graph inputs. Their names become node outputs below.
weight_names = {w.name for w in graph.initializer}
inputs = [i for i in graph.input if i.name not in weight_names]
del graph.input[:]
graph.input.extend(inputs)

kept, stored, nodes = [], [], []
for weight in graph.initializer:
    w = numpy_helper.to_array(weight)
    if w.dtype != np.float32 or w.size < 4096:
        kept.append(weight)
        continue
    name = weight.name
    if mode == "fp16":
        stored.append(numpy_helper.from_array(w.astype(np.float16), name + "_fp16"))
        nodes.append(helper.make_node("Cast", [name + "_fp16"], [name], to=TensorProto.FLOAT))
    else:
        channel_max = np.abs(w.reshape(w.shape[0], -1)).max(axis=1) / 127.0
        # Channels whose weights are all (almost) zero keep scale 1 and store zeros.
        scale = np.where(channel_max > 1e-30, channel_max, 1.0).astype(np.float32)
        scale = scale.reshape([w.shape[0]] + [1] * (w.ndim - 1))
        q = np.clip(np.round(w / scale), -127, 127).astype(np.int8)
        stored += [
            numpy_helper.from_array(q, name + "_q"),
            numpy_helper.from_array(scale, name + "_scale"),
        ]
        nodes += [
            helper.make_node("Cast", [name + "_q"], [name + "_f"], to=TensorProto.FLOAT),
            helper.make_node("Mul", [name + "_f", name + "_scale"], [name]),
        ]

del graph.initializer[:]
graph.initializer.extend(kept + stored)
all_nodes = nodes + list(graph.node)
del graph.node[:]
graph.node.extend(all_nodes)

onnx.checker.check_model(model)
onnx.save(model, dst)
