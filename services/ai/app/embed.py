"""Local, free embeddings. multilingual-e5-small covers about 100 languages, including Hindi and Telugu (MIT licence)."""
import os
import threading

NAME = "intfloat/multilingual-e5-small"
_model, _lock = None, threading.Lock()


def load(**kw):
    global _model
    with _lock:
        if _model is None:
            from fastembed import TextEmbedding
            from fastembed.common.model_description import ModelSource, PoolingType

            TextEmbedding.add_custom_model(model=NAME, pooling=PoolingType.MEAN, normalization=True, sources=ModelSource(hf=NAME), dim=384, model_file="onnx/model.onnx")
            _model = TextEmbedding(NAME, cache_dir=os.environ.get("MODEL_DIR", "/models"), threads=int(os.environ.get("EMBED_THREADS", "2")), **kw)
    return _model


def embed(texts: list[str], kind: str) -> list[list[float]]:
    # This model was trained with these prefixes and is clearly worse without them.
    return [v.tolist() for v in load(local_files_only=True).embed([f"{kind}: {t}" for t in texts], batch_size=16)]


if __name__ == "__main__":  # run while building the image, so the running service never downloads anything
    load()
