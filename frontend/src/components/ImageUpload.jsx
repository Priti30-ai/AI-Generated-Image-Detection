import { useState, useRef, useEffect, useCallback } from "react";
import { predictImage, fetchImageFromUrl } from "../services/api";
import "../styles/ImageUpload.css";

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const SUPPORTED_EXTENSIONS = /\.(png|jpe?g|webp|gif|bmp|tiff?|avif|ico)$/i;
const MIME_TO_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/avif": "avif",
  "image/x-icon": "ico",
};

// Sample test images fetched via backend proxy to avoid browser CORS errors
const SAMPLE_PRESETS = [
  {
    name: "AI Generated Art",
    type: "AI",
    url: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=600&auto=format&fit=crop&q=80",
  },
  {
    name: "Real Camera Photo",
    type: "Real",
    url: "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=600&auto=format&fit=crop&q=80",
  },
  {
    name: "Real Landscape",
    type: "Real",
    url: "https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?w=600&auto=format&fit=crop&q=80",
  },
];

function ImageUpload({ onPredictionSuccess }) {
  const [activeTab, setActiveTab] = useState("upload"); // 'upload' | 'camera' | 'url' | 'samples'
  const [selectedFile, setSelectedFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isFetchingImage, setIsFetchingImage] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isDragActive, setIsDragActive] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState("");
  const [isCameraActive, setIsCameraActive] = useState(false);

  const fileInputRef = useRef(null);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const previewUrlRef = useRef(null);
  const isMountedRef = useRef(true);
  const activeTabRef = useRef(activeTab);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraActive(false);
  }, []);

  const handleFileSelection = useCallback((file, customName) => {
    setErrorMessage("");

    if (!file) return;

    const mime = (file.type || "").toLowerCase();
    if (mime === "image/svg+xml" || (!mime && /\.svg$/i.test(file.name || ""))) {
      setErrorMessage("SVG vector images are not supported. Please use PNG, JPG, WEBP, GIF, or BMP.");
      return;
    }

    const hasValidMime = mime.startsWith("image/");
    const hasValidExt = SUPPORTED_EXTENSIONS.test(file.name || "");
    if (!hasValidMime && !hasValidExt) {
      setErrorMessage("Please select a valid image format (PNG, JPG, JPEG, WEBP, GIF, BMP).");
      return;
    }

    if (file.size === 0) {
      setErrorMessage("Selected file is empty. Please choose a valid image.");
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      setErrorMessage("File size exceeds 10MB. Please choose a smaller image.");
      return;
    }

    if (previewUrlRef.current && previewUrlRef.current.startsWith("blob:")) {
      URL.revokeObjectURL(previewUrlRef.current);
    }

    const namedFile = customName
      ? new File([file], customName, { type: file.type || "image/png" })
      : file;

    const objectUrl = URL.createObjectURL(namedFile);
    previewUrlRef.current = objectUrl;
    setSelectedFile(namedFile);
    setPreviewUrl(objectUrl);
  }, []);

  // Track mount status and stop camera on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
    };
  }, []);

  // Global Clipboard Paste (Ctrl+V) listener
  useEffect(() => {
    const handlePaste = (event) => {
      const items = event.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image") !== -1) {
          const blob = items[i].getAsFile();
          if (blob) {
            stopCamera();
            handleFileSelection(blob, "pasted-image.png");
            break;
          }
        }
      }
    };

    window.addEventListener("paste", handlePaste);
    return () => {
      window.removeEventListener("paste", handlePaste);
    };
  }, [handleFileSelection, stopCamera]);

  // Attach active camera stream once <video> mounts, or stop camera on tab switch
  useEffect(() => {
    if (activeTab !== "camera") {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      return;
    }

    if (isCameraActive && streamRef.current && videoRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [activeTab, isCameraActive, previewUrl]);

  const handleInputChange = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileSelection(file);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    setIsDragActive(true);
  };

  const handleDragLeave = () => {
    setIsDragActive(false);
  };

  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileSelection(file);
    }
  };

  const handleRemoveFile = () => {
    if (previewUrl && previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(previewUrl);
    }
    previewUrlRef.current = null;
    setSelectedFile(null);
    setPreviewUrl(null);
    setErrorMessage("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  // Live Camera handlers
  const startCamera = async () => {
    setErrorMessage("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMessage("Camera access is not supported in this browser or requires HTTPS/localhost.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
      });
      if (!isMountedRef.current || activeTabRef.current !== "camera") {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setIsCameraActive(true);
    } catch (err) {
      console.error("Camera access error:", err);
      setErrorMessage("Unable to access camera. Please allow camera permissions in your browser.");
    }
  };

  const captureFrame = () => {
    if (!videoRef.current) return;

    const video = videoRef.current;
    if (!video.videoWidth || !video.videoHeight) {
      setErrorMessage("Camera feed is still initializing. Please try again in a moment.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob((blob) => {
      if (blob) {
        handleFileSelection(blob, "live-capture.jpg");
        stopCamera();
      }
    }, "image/jpeg", 0.95);
  };

  // Shared helper to extract meaningful error messages from Blob/Axios errors
  const extractApiError = async (err, fallback) => {
    if (err.response?.data instanceof Blob) {
      try {
        const text = await err.response.data.text();
        const parsed = JSON.parse(text);
        if (parsed?.detail) {
          return parsed.detail;
        }
      } catch {
        // Ignore JSON parse failures and use fallback below
      }
    }
    if (err.response?.data?.detail) {
      return err.response.data.detail;
    }
    if (err.request && !err.response) {
      return "Failed to connect to backend server. Ensure FastAPI backend is running.";
    }
    return err.message || fallback;
  };

  // URL Loader handler
  const handleLoadUrl = async (e) => {
    e.preventDefault();
    const trimmedUrl = imageUrlInput.trim();
    if (!trimmedUrl) {
      setErrorMessage("Please enter an image URL.");
      return;
    }

    const isDataImage = trimmedUrl.startsWith("data:image/");
    const isHttpUrl = /^https?:\/\//i.test(trimmedUrl);
    if (!isDataImage && !isHttpUrl) {
      setErrorMessage("Please enter a valid http:// or https:// image URL.");
      return;
    }

    setIsFetchingImage(true);
    setErrorMessage("");

    try {
      let blob;
      if (isDataImage) {
        const response = await fetch(trimmedUrl);
        if (!response.ok) {
          throw new Error("Could not decode the provided image data URL.");
        }
        blob = await response.blob();
      } else {
        blob = await fetchImageFromUrl(trimmedUrl);
      }

      const mime = (blob?.type || "").toLowerCase();
      if (mime === "image/svg+xml") {
        throw new Error("SVG vector images are not supported. Please use PNG, JPG, WEBP, GIF, or BMP.");
      }
      if (!blob || !mime.startsWith("image/")) {
        throw new Error("URL does not point to a valid image.");
      }

      const ext = MIME_TO_EXT[mime] || "jpg";
      handleFileSelection(blob, `web-image.${ext}`);
      setImageUrlInput("");
    } catch (err) {
      console.error("URL load error:", err);
      const message = await extractApiError(err, "Failed to load image from URL.");
      setErrorMessage(message);
    } finally {
      setIsFetchingImage(false);
    }
  };

  // Sample Preset loader (uses backend proxy to avoid browser CORS restrictions)
  const handleSelectSample = async (sample) => {
    if (isFetchingImage || isLoading) return;
    setIsFetchingImage(true);
    setErrorMessage("");

    try {
      const blob = await fetchImageFromUrl(sample.url);
      const mime = (blob?.type || "").toLowerCase();
      if (!blob || !mime.startsWith("image/")) {
        throw new Error("Sample did not return a valid image.");
      }
      const ext = MIME_TO_EXT[mime] || "jpg";
      handleFileSelection(blob, `${sample.name.toLowerCase().replace(/\s+/g, "_")}.${ext}`);
    } catch (err) {
      console.error("Failed loading sample:", err);
      const message = await extractApiError(
        err,
        "Could not load sample image. Please upload a file instead."
      );
      setErrorMessage(message);
    } finally {
      setIsFetchingImage(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage("Please select, paste, or capture an image first.");
      return;
    }

    setIsLoading(true);
    setErrorMessage("");

    try {
      const result = await predictImage(selectedFile);
      if (onPredictionSuccess) {
        onPredictionSuccess(result, previewUrl);
      }
    } catch (err) {
      console.error("Prediction failed:", err);
      const serverError =
        err.response?.data?.detail ||
        (err.request && !err.response
          ? "Failed to connect to backend server. Ensure FastAPI backend is running."
          : err.message) ||
        "Failed to connect to backend server. Ensure FastAPI backend is running.";
      setErrorMessage(serverError);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="upload-container">
      {/* Input Source Tabs */}
      {!previewUrl && (
        <div className="input-source-tabs">
          <button
            type="button"
            className={`tab-btn ${activeTab === "upload" ? "active" : ""}`}
            onClick={() => {
              stopCamera();
              setErrorMessage("");
              setActiveTab("upload");
            }}
          >
            <span className="tab-icon">📁</span>
            <span className="tab-label">File / Paste</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "camera" ? "active" : ""}`}
            onClick={() => {
              activeTabRef.current = "camera";
              setErrorMessage("");
              setActiveTab("camera");
              startCamera();
            }}
          >
            <span className="tab-icon">📷</span>
            <span className="tab-label">Live Camera</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "url" ? "active" : ""}`}
            onClick={() => {
              stopCamera();
              setErrorMessage("");
              setActiveTab("url");
            }}
          >
            <span className="tab-icon">🌐</span>
            <span className="tab-label">Image URL</span>
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "samples" ? "active" : ""}`}
            onClick={() => {
              stopCamera();
              setErrorMessage("");
              setActiveTab("samples");
            }}
          >
            <span className="tab-icon">✨</span>
            <span className="tab-label">Samples</span>
          </button>
        </div>
      )}

      {/* Mode 1: File Dropzone / Paste */}
      {!previewUrl && activeTab === "upload" && (
        <div
          className={`dropzone ${isDragActive ? "drag-active" : ""}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
        >
          <span className="dropzone-icon">📁</span>
          <p className="dropzone-prompt">Drag & drop image here, or browse</p>
          <p className="dropzone-subtext">Supports PNG, JPG, WEBP, GIF, BMP (Max 10MB)</p>
          <div className="paste-badge">
            <span>💡 Tip: You can press <strong>Ctrl+V</strong> anywhere to paste an image</span>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="file-input-hidden"
            onChange={handleInputChange}
          />
        </div>
      )}

      {/* Mode 2: Live Camera Capture */}
      {!previewUrl && activeTab === "camera" && (
        <div className="camera-area">
          <video ref={videoRef} autoPlay playsInline muted className="camera-video" />
          <div className="camera-actions">
            {!isCameraActive ? (
              <button type="button" className="action-pill-btn" onClick={startCamera}>
                Start Camera
              </button>
            ) : (
              <button type="button" className="action-pill-btn capture-btn" onClick={captureFrame}>
                📸 Take Snapshot
              </button>
            )}
          </div>
        </div>
      )}

      {/* Mode 3: Image URL Input */}
      {!previewUrl && activeTab === "url" && (
        <form className="url-form" onSubmit={handleLoadUrl} noValidate>
          <input
            type="url"
            placeholder="Paste public image URL (https://...)"
            value={imageUrlInput}
            onChange={(e) => setImageUrlInput(e.target.value)}
            className="url-input"
            disabled={isFetchingImage}
            required
          />
          <button
            type="submit"
            className="url-btn"
            disabled={isFetchingImage || !imageUrlInput.trim()}
          >
            {isFetchingImage ? "Loading..." : "Load Image"}
          </button>
        </form>
      )}

      {/* Mode 4: Samples */}
      {!previewUrl && activeTab === "samples" && (
        <div className="samples-grid">
          {SAMPLE_PRESETS.map((sample, idx) => (
            <div
              key={idx}
              className={`sample-card ${isFetchingImage ? "disabled" : ""}`}
              onClick={() => handleSelectSample(sample)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleSelectSample(sample);
                }
              }}
            >
              <img src={sample.url} alt={sample.name} className="sample-thumb" />
              <div className="sample-info">
                <span className="sample-name">{sample.name}</span>
                <span className={`sample-tag ${sample.type === "Real" ? "tag-real" : "tag-ai"}`}>
                  {sample.type}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Selected Image Preview Area */}
      {previewUrl && (
        <div className="selected-preview-area">
          <div className="preview-container">
            <img src={previewUrl} alt="Selected preview" className="preview-image" />
          </div>
          <div className="file-info-bar">
            <span className="file-name">{selectedFile?.name || "Image ready"}</span>
            <button
              type="button"
              className="remove-file-btn"
              onClick={handleRemoveFile}
              disabled={isLoading}
            >
              Remove
            </button>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="error-banner">
          <span>⚠️</span>
          <span>{errorMessage}</span>
        </div>
      )}

      <div className="upload-actions">
        <button
          type="button"
          className="submit-btn"
          onClick={handleSubmit}
          disabled={!selectedFile || isLoading || isFetchingImage}
        >
          {isLoading ? (
            <>
              <span className="spinner" />
              <span>Analyzing Image...</span>
            </>
          ) : (
            <span>Detect Image</span>
          )}
        </button>
      </div>
    </div>
  );
}

export default ImageUpload;