import os
import sys
import io
import http.client
import ipaddress
import socket
import urllib.error
import urllib.parse
import urllib.request
from contextlib import asynccontextmanager

from PIL import Image, UnidentifiedImageError
from fastapi import FastAPI, File, UploadFile, HTTPException, Response, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import tensorflow as tf


# Ensure backend folder is available in sys.path
BACKEND_ROOT = os.path.dirname(os.path.abspath(__file__))

if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

try:
    from backend.scripts.inference_utils import run_prediction
except ImportError:
    from scripts.inference_utils import run_prediction


# Model path inside backend/model/
MODEL_PATH = os.path.join(
    BACKEND_ROOT,
    "model",
    "ai_generated_image_detector.keras"
)

MAX_FILE_SIZE = 10 * 1024 * 1024  # 10MB
URL_FETCH_TIMEOUT = 15  # seconds
MAX_REDIRECTS = 5
PIL_FORMAT_TO_MIME = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
    "BMP": "image/bmp",
    "TIFF": "image/tiff",
    "ICO": "image/x-icon",
    "MPO": "image/jpeg",
    "AVIF": "image/avif",
}


class ImageUrlRequest(BaseModel):
    url: str


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _validate_public_url(raw_url: str) -> str:
    url = raw_url.strip()
    if any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image URL: URL contains spaces or control characters.",
        )

    try:
        parsed = urllib.parse.urlparse(url)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image URL format.",
        )

    if parsed.scheme not in ("http", "https"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only http:// and https:// image URLs are supported.",
        )

    if not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image URL: missing hostname.",
        )

    try:
        addr_info = socket.getaddrinfo(
            parsed.hostname,
            port,
            type=socket.SOCK_STREAM,
        )
    except (socket.gaierror, UnicodeError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Could not resolve host '{parsed.hostname}'.",
        )

    for info in addr_info:
        ip_str = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        if not ip_obj.is_global:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Access to private, loopback, or non-public URLs is not allowed.",
            )

    return url


def _download_image_bytes(raw_url: str) -> tuple[bytes, str]:
    opener = urllib.request.build_opener(_NoRedirectHandler())
    current_url = raw_url

    for _ in range(MAX_REDIRECTS + 1):
        safe_url = _validate_public_url(current_url)
        req = urllib.request.Request(
            safe_url,
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/124.0.0.0 Safari/537.36"
                ),
                "Accept": "image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8",
            },
        )

        try:
            with opener.open(req, timeout=URL_FETCH_TIMEOUT) as resp:
                content_length = resp.headers.get("Content-Length")
                if content_length and content_length.isdigit() and int(content_length) > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Image exceeds the 10MB size limit.",
                    )

                chunks = []
                total = 0
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_FILE_SIZE:
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail="Image exceeds the 10MB size limit.",
                        )
                    chunks.append(chunk)

                contents = b"".join(chunks)
                if not contents:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="The provided URL returned an empty response.",
                    )

                # Validate actual image bytes and infer reliable MIME type
                try:
                    img = Image.open(io.BytesIO(contents))
                    img_format = (img.format or "").upper()
                    img.verify()
                    img = Image.open(io.BytesIO(contents))
                    img.load()
                except (UnidentifiedImageError, Exception):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=(
                            "URL did not return a valid image. "
                            "Please copy and paste a direct image URL."
                        ),
                    )

                mime_type = PIL_FORMAT_TO_MIME.get(
                    img_format,
                    Image.MIME.get(img_format, "image/png"),
                )
                return contents, mime_type

        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                location = e.headers.get("Location")
                if not location:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail="Image server redirected without a target URL.",
                    )
                current_url = urllib.parse.urljoin(safe_url, location)
                continue
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Could not download image (HTTP {e.code} from remote server).",
            )
        except urllib.error.URLError as e:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Failed to fetch image from URL: {e.reason}",
            )
        except (http.client.InvalidURL, ValueError, UnicodeError) as e:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid image URL: {str(e)}",
            )
        except http.client.HTTPException as e:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Remote server returned an invalid HTTP response: {str(e)}",
            )
        except TimeoutError:
            raise HTTPException(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                detail="Timed out while downloading image from URL.",
            )

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Too many redirects while fetching image URL.",
    )

model = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global model

    if os.path.exists(MODEL_PATH):
        print(f"Loading model from {MODEL_PATH}...")
        model = tf.keras.models.load_model(MODEL_PATH)
        print("Model loaded successfully.")
    else:
        print(f"[WARNING] Model file not found at {MODEL_PATH}.")

    yield

    print("Shutting down backend...")


app = FastAPI(
    title="AI Generated Image Detection API",
    description="FastAPI service for classifying images as REAL or AI GENERATED",
    version="1.0.0",
    lifespan=lifespan,
)


# CORS configuration
allowed_origins_env = os.environ.get("ALLOWED_ORIGINS", "")

if allowed_origins_env:
    origins = [
        origin.strip()
        for origin in allowed_origins_env.split(",")
        if origin.strip()
    ]
else:
    origins = ["*"]


app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials="*" not in origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def root():
    return {
        "service": "AI Generated Image Detection API",
        "status": "ok",
        "model_loaded": model is not None,
        "endpoints": {
            "health": "/health",
            "predict": "/predict",
            "fetch_image": "/fetch-image",
            "docs": "/docs",
        },
    }


@app.get("/health")
def health_check():
    return {"status": "ok", "model_loaded": model is not None}


@app.post("/fetch-image")
def fetch_image(payload: ImageUrlRequest):
    """
    Safely fetches a public image URL server-side (avoiding browser CORS limits),
    validates that it is a real image under 10MB, and returns its bytes.
    """
    contents, mime_type = _download_image_bytes(payload.url)
    return Response(content=contents, media_type=mime_type)


@app.post("/predict")
async def predict_image(file: UploadFile = File(...)):
    """
    Accepts an uploaded image file,
    validates file size and image format,
    and returns classification label and confidence score.
    """

    global model

    # Load model if it is not already loaded
    if model is None:
        if os.path.exists(MODEL_PATH):
            try:
                model = tf.keras.models.load_model(MODEL_PATH)
            except Exception as e:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail=f"Failed to load model: {str(e)}",
                )
        else:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Model is not loaded or model file not found.",
            )

    # Read uploaded file
    contents = await file.read()

    # Check empty file
    if len(contents) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    # Check file size
    if len(contents) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"File size exceeds the 10MB limit "
                f"({len(contents)} bytes received)."
            ),
        )

    # Validate image
    try:
        pil_image = Image.open(io.BytesIO(contents))
        pil_image.verify()

        # Reopen after verify() and load full image data without premature RGB conversion
        # so inference_utils can apply EXIF orientation and alpha compositing properly.
        pil_image = Image.open(io.BytesIO(contents))
        pil_image.load()

    except (UnidentifiedImageError, Exception) as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid or corrupted image file: {str(e)}",
        )

    # Run prediction
    try:
        result = run_prediction(model, pil_image)

        return {
            "label": result["label"],
            "confidence": float(result["confidence"]),
        }

    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Inference error: {str(e)}",
        )