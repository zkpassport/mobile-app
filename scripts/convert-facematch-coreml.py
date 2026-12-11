#!/usr/bin/env python3
"""
Convert a MobileFaceNet face-embedding model to Core ML for the iOS App Clip's
on-device matcher (FaceMatcher.swift). Output: mobilefacenet.mlmodel (~4-8 MB),
hosted at the FaceMatcher.modelURL CDN path and lazy-downloaded by the clip.

Why MobileFaceNet: the full-app path uses ArcFace via ONNX Runtime (166 MB model
+ 27 MB linked runtime) - impossible in the 15 MB clip. MobileFaceNet + Core ML
(built into iOS, nothing to link) fits. Accuracy is slightly lower (see notes).

Source model: use a MobileFaceNet exported to ONNX. A common one is insightface's
MobileFaceNet (e.g. from the `insightface` model zoo / `deepinsight`) or any
112x112 ArcFace-trained MobileFaceNet ONNX. Put its path in SRC below.

    pip install coremltools onnx
    python scripts/convert-facematch-coreml.py path/to/mobilefacenet.onnx

CRITICAL - keep app + clip consistent: whatever model you pick here, the DG2 photo
and the live capture must both be embedded with THIS model (the clip does both, so
that's automatic), and the cosine threshold in FaceMatcher.swift must be CALIBRATED
against a labelled test set (measure FAR/FRR; pick the operating point). If you also
migrate the full app to MobileFaceNet later, use the same weights so a clip-made
proof and an app-made proof behave identically.
"""
import sys
import coremltools as ct

# Use the SAME ArcFace the full app ships (PR #356: arcface_int8.onnx) so the clip's
# embeddings + threshold match the app. Convert ONNX->Core ML (free iOS runtime, no
# 27MB ORT to link). Host the output at FaceMatcher.modelURL.
SRC = sys.argv[1] if len(sys.argv) > 1 else "arcface_int8.onnx"
OUT = "arcface.mlmodel"
SIDE = 112  # ArcFace input

# ArcFace/MobileFaceNet normalization is (pixel - 127.5) / 128, per channel.
# Bake it into the Core ML image input so Swift can pass a raw RGB pixel buffer.
scale = 1.0 / 128.0
bias = [-127.5 / 128.0] * 3

print(f"Converting {SRC} -> {OUT} (image input {SIDE}x{SIDE}, normalization baked in)")
image_input = ct.ImageType(
    name="input",                     # FaceMatcher reads the name from the description, but keep it stable
    shape=(1, 3, SIDE, SIDE),
    scale=scale,
    bias=bias,
    color_layout=ct.colorlayout.RGB,
)

mlmodel = ct.convert(
    SRC,
    inputs=[image_input],
    minimum_deployment_target=ct.target.iOS16,  # matches the clip's deployment target
    compute_units=ct.ComputeUnit.ALL,
)
mlmodel.short_description = "MobileFaceNet face embedding (App Clip on-device matcher)"
mlmodel.save(OUT)
print(f"Wrote {OUT}. Next: validate FAR/FRR on a test set, set FaceMatcher.threshold, "
      f"then host at FaceMatcher.modelURL.")
