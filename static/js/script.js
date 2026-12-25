/**
 * CloudVault – Mini Cloud File Sharing System
 * Integrated Frontend Client (Vanilla JavaScript)
 *
 * - Files, metadata, storage stats, sharing flags, previews, downloads,
 *   and deletions all communicate directly with the Python Flask + SQLite backend.
 * - Authentication & Admin approved-email management use Flask session cookies.
 * - No demo sample files or localStorage file persistence are used.
 */

(() => {
  "use strict";

  /* =========================================================================
     1. Configuration & Constants
     ========================================================================= */
  const CONFIG = {
    ALLOWED_EXTENSIONS: ["pdf", "docx", "txt", "jpg", "jpeg", "png", "zip"],
    IMAGE_EXTENSIONS: ["jpg", "jpeg", "png"],
    DOCUMENT_EXTENSIONS: ["pdf", "docx", "txt"],
    ARCHIVE_EXTENSIONS: ["zip"],
    PREVIEWABLE_EXTENSIONS: ["pdf", "jpg", "jpeg", "png", "txt"],
    MAX_FILE_SIZE_BYTES: 20 * 1024 * 1024, // 20 MB per file
    DEFAULT_QUOTA_BYTES: 500 * 1024 * 1024, // 500 MB default quota
    RECENT_DAYS: 7,
  };

  const SECTION_META = {
    dashboard: {
      title: "Dashboard",
      subtitle: "Upload, preview, download, and manage your files stored securely on the server.",
      filesTitle: "Recent & Uploaded Files",
      showOverview: true,
      showFiles: true,
      showSettings: false,
    },
    "my-files": {
      title: "My Files",
      subtitle: "Browse, search, filter, preview, download, and organize your uploaded files.",
      filesTitle: "All Files",
      showOverview: false,
      showFiles: true,
      showSettings: false,
    },
    recent: {
      title: "Recent Files",
      subtitle: `Files uploaded within the last ${CONFIG.RECENT_DAYS} days, newest first.`,
      filesTitle: "Recent Uploads",
      showOverview: false,
      showFiles: true,
      showSettings: false,
    },
    images: {
      title: "Images",
      subtitle: "Preview and manage your uploaded JPG and PNG image files.",
      filesTitle: "Image Gallery",
      showOverview: false,
      showFiles: true,
      showSettings: false,
    },
    documents: {
      title: "Documents",
      subtitle: "View uploaded PDF, DOCX, and TXT study materials and reports.",
      filesTitle: "Documents",
      showOverview: false,
      showFiles: true,
      showSettings: false,
    },
    shared: {
      title: "Shared Files",
      subtitle: "Files marked as shared in SQLite.",
      filesTitle: "Shared With Others",
      showOverview: false,
      showFiles: true,
      showSettings: false,
    },
    settings: {
      title: "Settings",
      subtitle: "Server storage configuration and system status overview.",
      filesTitle: "",
      showOverview: false,
      showFiles: false,
      showSettings: true,
    },
  };

  /* =========================================================================
     2. Backend File API Client (Flask + SQLite)
     ========================================================================= */
  const FileApiService = {
    async requestJson(url, options = {}) {
      const response = await fetch(url, {
        credentials: "same-origin",
        ...options,
      });

      let payload = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }

      if (!response.ok) {
        const err = new Error(payload.error || `Request failed (${response.status})`);
        err.status = response.status;
        err.payload = payload;
        throw err;
      }
      return payload;
    },

    listFiles() {
      return this.requestJson("/files", { method: "GET" });
    },

    getStorage() {
      return this.requestJson("/storage", { method: "GET" });
    },

    uploadFiles(browserFiles, onProgress) {
      return new Promise((resolve, reject) => {
        const formData = new FormData();
        for (const file of browserFiles) {
          formData.append("files", file, file.name);
        }

        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/upload", true);
        xhr.withCredentials = true;

        xhr.upload.addEventListener("progress", (event) => {
          if (event.lengthComputable && typeof onProgress === "function") {
            const percent = Math.round((event.loaded / event.total) * 100);
            onProgress(percent, event.loaded, event.total);
          }
        });

        xhr.addEventListener("load", () => {
          let payload = {};
          try {
            payload = JSON.parse(xhr.responseText || "{}");
          } catch {
            payload = {};
          }

          if (xhr.status >= 200 && xhr.status < 300) {
            resolve({ status: xhr.status, payload });
          } else {
            const err = new Error(payload.error || `Upload failed (${xhr.status})`);
            err.status = xhr.status;
            err.payload = payload;
            reject(err);
          }
        });

        xhr.addEventListener("error", () => {
          const err = new Error("Network error during upload. Ensure the Flask server is running.");
          err.status = 0;
          reject(err);
        });

        xhr.send(formData);
      });
    },

    toggleShare(storedFilename, isShared) {
      return this.requestJson(`/share/${encodeURIComponent(storedFilename)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_shared: isShared }),
      });
    },

    deleteFile(storedFilename) {
      return this.requestJson(`/delete/${encodeURIComponent(storedFilename)}`, {
        method: "DELETE",
      });
    },

    downloadUrl(storedFilename) {
      return `/download/${encodeURIComponent(storedFilename)}`;
    },

    previewUrl(storedFilename) {
      return `/preview/${encodeURIComponent(storedFilename)}`;
    },
  };

  /* =========================================================================
     3. Client View Cache (Always Populated from Flask / SQLite)
     ========================================================================= */
  const FileStore = {
    files: [],
    quotaBytes: CONFIG.DEFAULT_QUOTA_BYTES,
    isLoading: false,

    normalizeServerFile(raw) {
      const storedFilename = raw.stored_filename || raw.filename || "";
      const originalFilename = raw.original_filename || storedFilename;
      const ext = (raw.file_type || getFileExtension(originalFilename) || "").toLowerCase();
      return {
        id: storedFilename, // Use stored_filename as unique identifier matching API routes
        dbId: raw.id,
        originalFilename,
        storedFilename,
        fileType: ext,
        fileSize: Number(raw.file_size || 0),
        uploadDate: raw.upload_date || new Date().toISOString(),
        isShared: Boolean(raw.is_shared),
        previewable: typeof raw.previewable === "boolean"
          ? raw.previewable
          : CONFIG.PREVIEWABLE_EXTENSIONS.includes(ext),
        downloadUrl: raw.download_url || FileApiService.downloadUrl(storedFilename),
        previewUrl: raw.preview_url || (CONFIG.PREVIEWABLE_EXTENSIONS.includes(ext) ? FileApiService.previewUrl(storedFilename) : null),
      };
    },

    setFilesFromServer(serverFiles) {
      this.files = Array.isArray(serverFiles)
        ? serverFiles.map((item) => this.normalizeServerFile(item))
        : [];
    },

    setQuota(bytes) {
      this.quotaBytes = Number(bytes) || CONFIG.DEFAULT_QUOTA_BYTES;
    },

    getById(id) {
      return this.files.find((f) => f.id === id) || null;
    },

    queryFiles({ section = "dashboard", search = "", type = "all", sort = "date_desc" }) {
      const query = search.trim().toLowerCase();
      const cutoff = Date.now() - CONFIG.RECENT_DAYS * 24 * 3600 * 1000;

      const filtered = this.files.filter((file) => {
        if (section === "images" && !CONFIG.IMAGE_EXTENSIONS.includes(file.fileType)) {
          return false;
        }
        if (section === "documents" && !CONFIG.DOCUMENT_EXTENSIONS.includes(file.fileType)) {
          return false;
        }
        if (section === "shared" && !file.isShared) {
          return false;
        }
        if (section === "recent" && new Date(file.uploadDate).getTime() < cutoff) {
          return false;
        }
        if (type !== "all") {
          if (type === "jpg") {
            if (!["jpg", "jpeg"].includes(file.fileType)) return false;
          } else if (file.fileType !== type) {
            return false;
          }
        }
        if (query && !file.originalFilename.toLowerCase().includes(query)) {
          return false;
        }
        return true;
      });

      const sorted = [...filtered];
      sorted.sort((a, b) => {
        switch (sort) {
          case "name_asc":
            return a.originalFilename.localeCompare(b.originalFilename);
          case "name_desc":
            return b.originalFilename.localeCompare(a.originalFilename);
          case "size_desc":
            return b.fileSize - a.fileSize;
          case "size_asc":
            return a.fileSize - b.fileSize;
          case "date_asc":
            return new Date(a.uploadDate) - new Date(b.uploadDate);
          case "date_desc":
          default:
            return new Date(b.uploadDate) - new Date(a.uploadDate);
        }
      });

      return sorted;
    },

    getStats() {
      const cutoff = Date.now() - CONFIG.RECENT_DAYS * 24 * 3600 * 1000;
      let usedBytes = 0;
      let sharedCount = 0;
      let recentCount = 0;

      const categories = {
        documents: { count: 0, bytes: 0 },
        images: { count: 0, bytes: 0 },
        archives: { count: 0, bytes: 0 },
      };

      for (const file of this.files) {
        usedBytes += file.fileSize;
        if (file.isShared) sharedCount += 1;
        if (new Date(file.uploadDate).getTime() >= cutoff) recentCount += 1;

        if (CONFIG.DOCUMENT_EXTENSIONS.includes(file.fileType)) {
          categories.documents.count += 1;
          categories.documents.bytes += file.fileSize;
        } else if (CONFIG.IMAGE_EXTENSIONS.includes(file.fileType)) {
          categories.images.count += 1;
          categories.images.bytes += file.fileSize;
        } else if (CONFIG.ARCHIVE_EXTENSIONS.includes(file.fileType)) {
          categories.archives.count += 1;
          categories.archives.bytes += file.fileSize;
        }
      }

      const availableBytes = Math.max(0, this.quotaBytes - usedBytes);
      const usedPct = this.quotaBytes > 0 ? Math.min(100, (usedBytes / this.quotaBytes) * 100) : 0;

      return {
        totalFiles: this.files.length,
        usedBytes,
        availableBytes,
        quotaBytes: this.quotaBytes,
        usedPct,
        sharedCount,
        recentCount,
        categories,
      };
    },
  };

  /* =========================================================================
     4. Application State
     ========================================================================= */
  const state = {
    activeSection: "dashboard",
    searchQuery: "",
    typeFilter: "all",
    sortOrder: "date_desc",
    viewMode: "list", // "list" | "grid"
    selectedQueue: [], // [{ id, file, valid, reason }]
    isUploading: false,
    pendingDeleteId: null,
    activeShareId: null,
    activePreviewId: null,
    notifications: [],
    hasUnreadNotifs: false,
  };

  /* =========================================================================
     5. DOM References
     ========================================================================= */
  const els = {
    sidebar: document.getElementById("sidebar"),
    sidebarOverlay: document.getElementById("sidebarOverlay"),
    menuToggleBtn: document.getElementById("menuToggleBtn"),
    closeSidebarBtn: document.getElementById("closeSidebarBtn"),
    sidebarUploadBtn: document.getElementById("sidebarUploadBtn"),
    headerUploadBtn: document.getElementById("headerUploadBtn"),
    navItems: document.querySelectorAll(".nav-item"),
    brandLinks: document.querySelectorAll("[data-section]"),

    badgeAllCount: document.getElementById("badgeAllCount"),
    badgeRecentCount: document.getElementById("badgeRecentCount"),
    badgeImagesCount: document.getElementById("badgeImagesCount"),
    badgeDocsCount: document.getElementById("badgeDocsCount"),
    badgeSharedCount: document.getElementById("badgeSharedCount"),
    sidebarStoragePct: document.getElementById("sidebarStoragePct"),
    sidebarStorageBar: document.getElementById("sidebarStorageBar"),
    sidebarStorageText: document.getElementById("sidebarStorageText"),

    searchInput: document.getElementById("searchInput"),
    clearSearchBtn: document.getElementById("clearSearchBtn"),
    notificationBtn: document.getElementById("notificationBtn"),
    notificationDot: document.getElementById("notificationDot"),
    notificationPanel: document.getElementById("notificationPanel"),
    notificationList: document.getElementById("notificationList"),
    notificationEmpty: document.getElementById("notificationEmpty"),
    clearNotificationsBtn: document.getElementById("clearNotificationsBtn"),
    profileBtn: document.getElementById("profileBtn"),
    profileMenu: document.getElementById("profileMenu"),
    profileSettingsBtn: document.getElementById("profileSettingsBtn"),
    profileResetDemoBtn: document.getElementById("profileResetDemoBtn"),

    pageTitle: document.getElementById("pageTitle"),
    pageSubtitle: document.getElementById("pageSubtitle"),
    overviewSection: document.getElementById("overviewSection"),
    filesSection: document.getElementById("filesSection"),
    settingsSection: document.getElementById("settingsSection"),

    statTotalFiles: document.getElementById("statTotalFiles"),
    statFilesMeta: document.getElementById("statFilesMeta"),
    statStorageUsed: document.getElementById("statStorageUsed"),
    statUsedPct: document.getElementById("statUsedPct"),
    statStorageAvailable: document.getElementById("statStorageAvailable"),
    usagePercentBadge: document.getElementById("usagePercentBadge"),
    mainStorageProgress: document.getElementById("mainStorageProgress"),
    segDocs: document.getElementById("segDocs"),
    segImages: document.getElementById("segImages"),
    segArchives: document.getElementById("segArchives"),
    storageBarUsedLabel: document.getElementById("storageBarUsedLabel"),
    storageBarQuotaLabel: document.getElementById("storageBarQuotaLabel"),
    legendDocs: document.getElementById("legendDocs"),
    legendImages: document.getElementById("legendImages"),
    legendArchives: document.getElementById("legendArchives"),

    fileInput: document.getElementById("fileInput"),
    uploadDropzone: document.getElementById("uploadDropzone"),
    browseFilesBtn: document.getElementById("browseFilesBtn"),
    selectedQueueWrap: document.getElementById("selectedQueueWrap"),
    queueCountLabel: document.getElementById("queueCountLabel"),
    selectedQueueList: document.getElementById("selectedQueueList"),
    clearQueueBtn: document.getElementById("clearQueueBtn"),
    startUploadBtn: document.getElementById("startUploadBtn"),
    uploadProgressWrap: document.getElementById("uploadProgressWrap"),
    uploadProgressLabel: document.getElementById("uploadProgressLabel"),
    uploadProgressPct: document.getElementById("uploadProgressPct"),
    uploadProgressBar: document.getElementById("uploadProgressBar"),
    uploadProgressSub: document.getElementById("uploadProgressSub"),

    filesSectionTitle: document.getElementById("filesSectionTitle"),
    visibleFilesCount: document.getElementById("visibleFilesCount"),
    typeFilterSelect: document.getElementById("typeFilterSelect"),
    sortSelect: document.getElementById("sortSelect"),
    listViewBtn: document.getElementById("listViewBtn"),
    gridViewBtn: document.getElementById("gridViewBtn"),
    activeFiltersBar: document.getElementById("activeFiltersBar"),
    activeFiltersText: document.getElementById("activeFiltersText"),
    resetFiltersBtn: document.getElementById("resetFiltersBtn"),
    filesTableWrap: document.getElementById("filesTableWrap"),
    filesTableBody: document.getElementById("filesTableBody"),
    filesGridWrap: document.getElementById("filesGridWrap"),
    emptyState: document.getElementById("emptyState"),
    emptyStateTitle: document.getElementById("emptyStateTitle"),
    emptyStateMessage: document.getElementById("emptyStateMessage"),
    emptyStateBtn: document.getElementById("emptyStateBtn"),

    quotaSelect: document.getElementById("quotaSelect"),
    restoreDemoBtn: document.getElementById("restoreDemoBtn"),
    clearAllDemoBtn: document.getElementById("clearAllDemoBtn"),

    previewModal: document.getElementById("previewModal"),
    previewTypeBadge: document.getElementById("previewTypeBadge"),
    previewTitle: document.getElementById("previewTitle"),
    previewMeta: document.getElementById("previewMeta"),
    previewDownloadBtn: document.getElementById("previewDownloadBtn"),
    closePreviewBtn: document.getElementById("closePreviewBtn"),
    previewContent: document.getElementById("previewContent"),

    deleteModal: document.getElementById("deleteModal"),
    deleteModalTitle: document.getElementById("deleteModalTitle"),
    deleteModalText: document.getElementById("deleteModalText"),
    cancelDeleteBtn: document.getElementById("cancelDeleteBtn"),
    confirmDeleteBtn: document.getElementById("confirmDeleteBtn"),

    shareModal: document.getElementById("shareModal"),
    shareFileName: document.getElementById("shareFileName"),
    shareToggleInput: document.getElementById("shareToggleInput"),
    shareLinkInput: document.getElementById("shareLinkInput"),
    copyShareLinkBtn: document.getElementById("copyShareLinkBtn"),
    closeShareBtn: document.getElementById("closeShareBtn"),

    toastContainer: document.getElementById("toastContainer"),
  };

  /* =========================================================================
     6. Utility Helpers
     ========================================================================= */
  function getFileExtension(filename) {
    if (!filename || !filename.includes(".")) return "";
    return filename.split(".").pop().toLowerCase().trim();
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    const units = ["B", "KB", "MB", "GB"];
    const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / Math.pow(1024, idx);
    return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
  }

  function formatDate(isoString) {
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function formatTimeAgo(dateObj) {
    const secs = Math.floor((Date.now() - dateObj.getTime()) / 1000);
    if (secs < 10) return "Just now";
    if (secs < 60) return `${secs}s ago`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ago`;
  }

  function getFileVisual(ext) {
    if (ext === "pdf") return { cls: "file-pdf", label: "PDF" };
    if (ext === "docx") return { cls: "file-docx", label: "DOCX" };
    if (ext === "txt") return { cls: "file-txt", label: "TXT" };
    if (CONFIG.IMAGE_EXTENSIONS.includes(ext)) return { cls: "file-img", label: ext.toUpperCase() };
    if (ext === "zip") return { cls: "file-zip", label: "ZIP" };
    return { cls: "file-txt", label: (ext || "FILE").toUpperCase() };
  }

  function createSvg(pathMarkup, viewBox = "0 0 24 24", strokeWidth = "1.9") {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", strokeWidth);
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.innerHTML = pathMarkup;
    return svg;
  }

  function getFileTypeIconSvg(ext) {
    if (CONFIG.IMAGE_EXTENSIONS.includes(ext)) {
      return createSvg(
        '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/>'
      );
    }
    if (ext === "zip") {
      return createSvg(
        '<path d="M21 8v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8"/><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M10 12h4"/>'
      );
    }
    if (ext === "pdf") {
      return createSvg(
        '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Z"/><path d="M14 2v6h6M9 15h6M9 12h3"/>'
      );
    }
    return createSvg(
      '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'
    );
  }

  function isPreviewable(ext) {
    return CONFIG.PREVIEWABLE_EXTENSIONS.includes(ext);
  }

  /* =========================================================================
     7. Notifications & Toasts
     ========================================================================= */
  function addNotification(message, type = "info") {
    state.notifications.unshift({
      id: Date.now() + Math.random(),
      message,
      type,
      createdAt: new Date(),
    });
    if (state.notifications.length > 15) {
      state.notifications.pop();
    }
    state.hasUnreadNotifs = true;
    renderNotifications();
  }

  function renderNotifications() {
    els.notificationList.textContent = "";
    const hasItems = state.notifications.length > 0;
    els.notificationEmpty.classList.toggle("hidden", hasItems);
    els.notificationDot.classList.toggle("hidden", !state.hasUnreadNotifs || !hasItems);

    for (const item of state.notifications) {
      const li = document.createElement("li");
      li.className = "notification-item";

      const dot = document.createElement("span");
      dot.className = `notif-type-dot ${item.type}`;

      const copy = document.createElement("div");
      copy.className = "notif-copy";
      copy.textContent = item.message;

      const time = document.createElement("span");
      time.className = "notif-time";
      time.textContent = formatTimeAgo(item.createdAt);
      copy.appendChild(time);

      li.appendChild(dot);
      li.appendChild(copy);
      els.notificationList.appendChild(li);
    }
  }

  function showToast(message, type = "info") {
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;

    let iconMarkup = '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>';
    if (type === "success") {
      iconMarkup = '<circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/>';
    } else if (type === "error") {
      iconMarkup = '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>';
    }

    const msg = document.createElement("span");
    msg.className = "toast-msg";
    msg.textContent = message;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.appendChild(createSvg('<path d="M18 6 6 18M6 6l12 12"/>', "0 0 24 24", "2"));

    const dismiss = () => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 160ms ease, transform 160ms ease";
      setTimeout(() => toast.remove(), 170);
    };

    closeBtn.addEventListener("click", dismiss);
    toast.appendChild(createSvg(iconMarkup, "0 0 24 24", "2"));
    toast.appendChild(msg);
    toast.appendChild(closeBtn);
    els.toastContainer.appendChild(toast);

    setTimeout(dismiss, 4000);
  }

  /* =========================================================================
     8. Rendering: Storage, Badges, Files Table, Grid, Empty State
     ========================================================================= */
  function renderStorageStats() {
    const stats = FileStore.getStats();
    const pctRounded = stats.usedPct < 1 && stats.usedBytes > 0 ? stats.usedPct.toFixed(1) : Math.round(stats.usedPct);

    // Sidebar badges
    els.badgeAllCount.textContent = stats.totalFiles;
    els.badgeRecentCount.textContent = stats.recentCount;
    els.badgeImagesCount.textContent = stats.categories.images.count;
    els.badgeDocsCount.textContent = stats.categories.documents.count;
    els.badgeSharedCount.textContent = stats.sharedCount;

    // Sidebar mini storage widget
    els.sidebarStoragePct.textContent = `${pctRounded}%`;
    els.sidebarStorageBar.style.width = `${stats.usedPct}%`;
    els.sidebarStorageText.textContent = `${formatBytes(stats.usedBytes)} of ${formatBytes(stats.quotaBytes)} used`;

    // Overview KPIs
    els.statTotalFiles.textContent = stats.totalFiles;
    els.statFilesMeta.textContent = `${stats.sharedCount} shared · ${stats.recentCount} recent`;
    els.statStorageUsed.textContent = formatBytes(stats.usedBytes);
    els.statUsedPct.textContent = `${pctRounded}% of ${formatBytes(stats.quotaBytes)} quota`;
    els.statStorageAvailable.textContent = formatBytes(stats.availableBytes);

    // Progress breakdown bar
    els.usagePercentBadge.textContent = `${pctRounded}% used`;
    els.mainStorageProgress.setAttribute("aria-valuenow", String(Math.round(stats.usedPct)));
    els.storageBarUsedLabel.textContent = `${formatBytes(stats.usedBytes)} used`;
    els.storageBarQuotaLabel.textContent = `${formatBytes(stats.quotaBytes)} total`;

    const pctOfQuota = (bytes) => (stats.quotaBytes > 0 ? Math.min(100, (bytes / stats.quotaBytes) * 100) : 0);
    els.segDocs.style.width = `${pctOfQuota(stats.categories.documents.bytes)}%`;
    els.segImages.style.width = `${pctOfQuota(stats.categories.images.bytes)}%`;
    els.segArchives.style.width = `${pctOfQuota(stats.categories.archives.bytes)}%`;

    const plural = (n) => (n === 1 ? "file" : "files");
    els.legendDocs.textContent = `${formatBytes(stats.categories.documents.bytes)} · ${stats.categories.documents.count} ${plural(stats.categories.documents.count)}`;
    els.legendImages.textContent = `${formatBytes(stats.categories.images.bytes)} · ${stats.categories.images.count} ${plural(stats.categories.images.count)}`;
    els.legendArchives.textContent = `${formatBytes(stats.categories.archives.bytes)} · ${stats.categories.archives.count} ${plural(stats.categories.archives.count)}`;
  }

  function createActionButton({ cls, title, iconMarkup, onClick, disabled = false }) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `action-btn ${cls}`;
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.disabled = disabled;
    btn.appendChild(createSvg(iconMarkup, "0 0 24 24", "1.9"));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!disabled) onClick();
    });
    return btn;
  }

  function buildRowActions(file) {
    const wrap = document.createElement("div");
    wrap.className = "row-actions";
    const canPreview = isPreviewable(file.fileType);

    wrap.appendChild(
      createActionButton({
        cls: "preview",
        title: canPreview ? `Preview ${file.originalFilename}` : "Preview not available for this format",
        iconMarkup: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
        disabled: !canPreview,
        onClick: () => openPreviewModal(file.id),
      })
    );

    wrap.appendChild(
      createActionButton({
        cls: `share${file.isShared ? " is-shared" : ""}`,
        title: file.isShared ? `Manage sharing for ${file.originalFilename}` : `Share ${file.originalFilename}`,
        iconMarkup: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>',
        onClick: () => openShareModal(file.id),
      })
    );

    wrap.appendChild(
      createActionButton({
        cls: "download",
        title: `Download ${file.originalFilename}`,
        iconMarkup: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
        onClick: () => downloadFile(file.id),
      })
    );

    wrap.appendChild(
      createActionButton({
        cls: "delete",
        title: `Delete ${file.originalFilename}`,
        iconMarkup: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
        onClick: () => openDeleteModal(file.id),
      })
    );

    return wrap;
  }

  function renderFilesTable(files) {
    els.filesTableBody.textContent = "";
    for (const file of files) {
      const visual = getFileVisual(file.fileType);
      const canPreview = isPreviewable(file.fileType);

      const tr = document.createElement("tr");

      // Name cell
      const tdName = document.createElement("td");
      const fileCell = document.createElement("div");
      fileCell.className = "file-cell";

      const iconBox = document.createElement("span");
      iconBox.className = `file-icon-box ${visual.cls}`;
      iconBox.appendChild(getFileTypeIconSvg(file.fileType));

      const nameWrap = document.createElement("div");
      nameWrap.className = "file-name-wrap";

      const nameRow = document.createElement("div");
      nameRow.className = "file-name-row";

      const nameBtn = document.createElement("button");
      nameBtn.type = "button";
      nameBtn.className = `file-name-btn${canPreview ? " clickable" : ""}`;
      nameBtn.textContent = file.originalFilename;
      nameBtn.title = canPreview ? `Click to preview ${file.originalFilename}` : file.originalFilename;
      if (canPreview) {
        nameBtn.addEventListener("click", () => openPreviewModal(file.id));
      }
      nameRow.appendChild(nameBtn);

      if (file.isShared) {
        const sharedTag = document.createElement("span");
        sharedTag.className = "shared-tag";
        sharedTag.textContent = "Shared";
        nameRow.appendChild(sharedTag);
      }

      const subLabel = document.createElement("span");
      subLabel.className = "file-sub-label";
      subLabel.textContent = "Stored in SQLite & server uploads/";

      nameWrap.appendChild(nameRow);
      nameWrap.appendChild(subLabel);
      fileCell.appendChild(iconBox);
      fileCell.appendChild(nameWrap);
      tdName.appendChild(fileCell);

      // Type cell
      const tdType = document.createElement("td");
      const chip = document.createElement("span");
      chip.className = `type-chip ${visual.cls}`;
      chip.textContent = visual.label;
      tdType.appendChild(chip);

      // Size cell
      const tdSize = document.createElement("td");
      tdSize.className = "tabular";
      tdSize.textContent = formatBytes(file.fileSize);

      // Date cell
      const tdDate = document.createElement("td");
      tdDate.className = "tabular";
      tdDate.textContent = formatDate(file.uploadDate);

      // Actions cell
      const tdActions = document.createElement("td");
      tdActions.className = "text-right";
      tdActions.appendChild(buildRowActions(file));

      tr.appendChild(tdName);
      tr.appendChild(tdType);
      tr.appendChild(tdSize);
      tr.appendChild(tdDate);
      tr.appendChild(tdActions);
      els.filesTableBody.appendChild(tr);
    }
  }

  function renderFilesGrid(files) {
    els.filesGridWrap.textContent = "";
    for (const file of files) {
      const visual = getFileVisual(file.fileType);
      const canPreview = isPreviewable(file.fileType);

      const card = document.createElement("article");
      card.className = "file-grid-card";

      const thumb = document.createElement("div");
      thumb.className = "grid-thumb";
      thumb.title = canPreview ? `Preview ${file.originalFilename}` : file.originalFilename;
      if (canPreview) {
        thumb.addEventListener("click", () => openPreviewModal(file.id));
      }

      if (CONFIG.IMAGE_EXTENSIONS.includes(file.fileType)) {
        const img = document.createElement("img");
        img.src = file.previewUrl || FileApiService.previewUrl(file.storedFilename);
        img.alt = file.originalFilename;
        img.loading = "lazy";
        thumb.appendChild(img);
      } else {
        const icon = document.createElement("span");
        icon.className = `grid-thumb-icon ${visual.cls}`;
        icon.appendChild(getFileTypeIconSvg(file.fileType));
        thumb.appendChild(icon);
      }

      if (file.isShared) {
        const badge = document.createElement("span");
        badge.className = "grid-shared-badge";
        badge.textContent = "Shared";
        thumb.appendChild(badge);
      }

      const body = document.createElement("div");
      body.className = "grid-card-body";

      const name = document.createElement("p");
      name.className = "grid-card-name";
      name.textContent = file.originalFilename;
      name.title = file.originalFilename;

      const meta = document.createElement("p");
      meta.className = "grid-card-meta";
      meta.textContent = `${visual.label} · ${formatBytes(file.fileSize)} · ${formatDate(file.uploadDate)}`;

      const actions = document.createElement("div");
      actions.className = "grid-card-actions";
      const actionGroup = buildRowActions(file);
      actions.appendChild(actionGroup);

      body.appendChild(name);
      body.appendChild(meta);
      body.appendChild(actions);

      card.appendChild(thumb);
      card.appendChild(body);
      els.filesGridWrap.appendChild(card);
    }
  }

  function renderFilesSection() {
    if (state.activeSection === "settings") return;

    const files = FileStore.queryFiles({
      section: state.activeSection,
      search: state.searchQuery,
      type: state.typeFilter,
      sort: state.sortOrder,
    });

    const plural = files.length === 1 ? "file" : "files";
    els.visibleFilesCount.textContent = `${files.length} ${plural}`;

    const hasFilters = Boolean(state.searchQuery.trim() || state.typeFilter !== "all");
    els.activeFiltersBar.classList.toggle("hidden", !hasFilters);
    if (hasFilters) {
      const parts = [];
      if (state.searchQuery.trim()) parts.push(`Search: "${state.searchQuery.trim()}"`);
      if (state.typeFilter !== "all") parts.push(`Type: ${state.typeFilter.toUpperCase()}`);
      els.activeFiltersText.textContent = `Active filters — ${parts.join(" · ")}`;
    }

    const isEmpty = files.length === 0;
    els.emptyState.classList.toggle("hidden", !isEmpty);
    els.filesTableWrap.classList.toggle("hidden", isEmpty || state.viewMode !== "list");
    els.filesGridWrap.classList.toggle("hidden", isEmpty || state.viewMode !== "grid");

    if (isEmpty) {
      if (hasFilters) {
        els.emptyStateTitle.textContent = "No matching files found";
        els.emptyStateMessage.textContent = "Try a different search keyword or reset the file type filter.";
        els.emptyStateBtn.textContent = "Clear Filters";
      } else if (state.activeSection === "shared") {
        els.emptyStateTitle.textContent = "No shared files yet";
        els.emptyStateMessage.textContent = "Click the Share button on any file to add it to Shared Files.";
        els.emptyStateBtn.textContent = "Browse My Files";
      } else {
        els.emptyStateTitle.textContent = "No files in this folder yet";
        els.emptyStateMessage.textContent = "Upload documents, images, or ZIP archives to get started.";
        els.emptyStateBtn.textContent = "Upload Files";
      }
      return;
    }

    if (state.viewMode === "grid") {
      renderFilesGrid(files);
    } else {
      renderFilesTable(files);
    }
  }

  function renderSectionVisibility() {
    const meta = SECTION_META[state.activeSection] || SECTION_META.dashboard;
    els.pageTitle.textContent = meta.title;
    els.pageSubtitle.textContent = meta.subtitle;
    els.filesSectionTitle.textContent = meta.filesTitle;

    els.overviewSection.classList.toggle("hidden", !meta.showOverview);
    els.filesSection.classList.toggle("hidden", !meta.showFiles);
    els.settingsSection.classList.toggle("hidden", !meta.showSettings);

    els.navItems.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.section === state.activeSection);
    });
  }

  function renderAll() {
    renderSectionVisibility();
    renderStorageStats();
    renderFilesSection();
  }

  /* =========================================================================
     9. Navigation & View Controls
     ========================================================================= */
  function navigateToSection(section) {
    if (!SECTION_META[section]) return;
    state.activeSection = section;

    // Reset type filter when switching sections so e.g. Type=PDF doesn't empty Images
    state.typeFilter = "all";
    els.typeFilterSelect.value = "all";

    // Automatically preview Images in grid view while defaulting other tabs to list view
    if (section === "images") {
      setViewMode("grid", false);
    } else if (section !== "settings") {
      setViewMode("list", false);
    }

    closeMobileSidebar();
    renderAll();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function setViewMode(mode, shouldRender = true) {
    state.viewMode = mode === "grid" ? "grid" : "list";
    els.listViewBtn.classList.toggle("active", state.viewMode === "list");
    els.listViewBtn.setAttribute("aria-pressed", String(state.viewMode === "list"));
    els.gridViewBtn.classList.toggle("active", state.viewMode === "grid");
    els.gridViewBtn.setAttribute("aria-pressed", String(state.viewMode === "grid"));
    if (shouldRender) renderFilesSection();
  }

  function openMobileSidebar() {
    els.sidebar.classList.add("open");
    els.sidebarOverlay.classList.add("open");
  }

  function closeMobileSidebar() {
    els.sidebar.classList.remove("open");
    els.sidebarOverlay.classList.remove("open");
  }

  function closePopovers() {
    els.notificationPanel.classList.add("hidden");
    els.notificationBtn.setAttribute("aria-expanded", "false");
    els.profileMenu.classList.add("hidden");
    els.profileBtn.setAttribute("aria-expanded", "false");
  }

  /* =========================================================================
     10. Upload Queue & Animated Progress Demonstration
     ========================================================================= */
  function validateBrowserFile(file) {
    const ext = getFileExtension(file.name);
    if (!CONFIG.ALLOWED_EXTENSIONS.includes(ext)) {
      return {
        valid: false,
        reason: `Unsupported type (.${ext || "unknown"}). Allowed: PDF, DOCX, TXT, JPG, PNG, ZIP.`,
      };
    }
    if (file.size === 0) {
      return { valid: false, reason: "File is empty (0 B)." };
    }
    if (file.size > CONFIG.MAX_FILE_SIZE_BYTES) {
      return { valid: false, reason: "Exceeds 20 MB per-file limit." };
    }
    return { valid: true, reason: "Ready to upload" };
  }

  function addFilesToQueue(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;

    // Ensure user can see the upload queue on dashboard
    if (state.activeSection !== "dashboard") {
      navigateToSection("dashboard");
    }

    for (const file of incoming) {
      const check = validateBrowserFile(file);
      state.selectedQueue.push({
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        ext: getFileExtension(file.name),
        valid: check.valid,
        reason: check.reason,
      });
    }

    renderSelectedQueue();
    els.uploadDropzone.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function renderSelectedQueue() {
    const count = state.selectedQueue.length;
    els.selectedQueueWrap.classList.toggle("hidden", count === 0);
    if (count === 0) return;

    const validCount = state.selectedQueue.filter((q) => q.valid).length;
    els.queueCountLabel.textContent = `${count} file${count === 1 ? "" : "s"} selected (${validCount} valid)`;
    els.startUploadBtn.disabled = validCount === 0 || state.isUploading;
    els.startUploadBtn.textContent =
      validCount === 0
        ? "No Valid Files to Upload"
        : `Upload ${validCount} Selected File${validCount === 1 ? "" : "s"}`;

    els.selectedQueueList.textContent = "";
    for (const item of state.selectedQueue) {
      const visual = getFileVisual(item.ext);
      const li = document.createElement("li");
      li.className = `queue-item${item.valid ? "" : " invalid"}`;

      const iconBox = document.createElement("span");
      iconBox.className = `file-icon-box sm ${visual.cls}`;
      iconBox.appendChild(getFileTypeIconSvg(item.ext));

      const info = document.createElement("div");
      info.className = "queue-item-info";

      const name = document.createElement("span");
      name.className = "queue-item-name";
      name.textContent = item.file.name;

      const meta = document.createElement("span");
      meta.className = "queue-item-meta";
      meta.textContent = item.valid
        ? `${formatBytes(item.file.size)} · ${(item.ext || "file").toUpperCase()}`
        : `${formatBytes(item.file.size)} · ${item.reason}`;

      info.appendChild(name);
      info.appendChild(meta);

      const pill = document.createElement("span");
      pill.className = `queue-status-pill ${item.valid ? "ok" : "err"}`;
      pill.textContent = item.valid ? "Ready" : "Invalid";

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "queue-remove-btn";
      removeBtn.title = "Remove from selection";
      removeBtn.setAttribute("aria-label", `Remove ${item.file.name}`);
      removeBtn.appendChild(createSvg('<path d="M18 6 6 18M6 6l12 12"/>', "0 0 24 24", "2"));
      removeBtn.addEventListener("click", () => {
        state.selectedQueue = state.selectedQueue.filter((q) => q.id !== item.id);
        renderSelectedQueue();
      });

      li.appendChild(iconBox);
      li.appendChild(info);
      li.appendChild(pill);
      li.appendChild(removeBtn);
      els.selectedQueueList.appendChild(li);
    }
  }

  async function refreshFilesFromServer(showFeedback = false) {
    FileStore.isLoading = true;
    try {
      const data = await FileApiService.listFiles();
      FileStore.setFilesFromServer(data.files || []);
      renderStorageStats();
      renderFilesSection();
      if (showFeedback) {
        showToast("Files refreshed from server.", "info");
      }
    } catch (err) {
      if (err.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      showToast(err.message || "Failed to load files from server.", "error");
    } finally {
      FileStore.isLoading = false;
    }
  }

  async function uploadSelectedFiles() {
    if (state.isUploading) return;
    const validItems = state.selectedQueue.filter((q) => q.valid);
    const invalidCount = state.selectedQueue.length - validItems.length;

    if (validItems.length === 0) {
      showToast("Please select at least one valid supported file.", "error");
      return;
    }

    const batchBytes = validItems.reduce((sum, item) => sum + item.file.size, 0);
    const totalLabel = formatBytes(batchBytes);

    state.isUploading = true;
    els.startUploadBtn.disabled = true;
    els.uploadProgressWrap.classList.remove("hidden");
    els.uploadProgressBar.style.width = "0%";
    els.uploadProgressPct.textContent = "0%";
    els.uploadProgressLabel.textContent = `Uploading ${validItems.length} file${validItems.length === 1 ? "" : "s"}...`;
    els.uploadProgressSub.textContent = `Sending ${totalLabel} to CloudVault server...`;

    try {
      const { status, payload } = await FileApiService.uploadFiles(
        validItems.map((item) => item.file),
        (percent, loaded, total) => {
          els.uploadProgressBar.style.width = `${percent}%`;
          els.uploadProgressPct.textContent = `${percent}%`;
          els.uploadProgressSub.textContent = `${formatBytes(loaded)} of ${formatBytes(total)} uploaded`;
        }
      );

      els.uploadProgressBar.style.width = "100%";
      els.uploadProgressPct.textContent = "100%";
      els.uploadProgressLabel.textContent = "Upload complete!";

      const uploadedCount = (payload.uploaded || []).length;
      const serverErrors = payload.errors || [];
      els.uploadProgressSub.textContent = `${uploadedCount} file${uploadedCount === 1 ? "" : "s"} saved to server storage & SQLite.`;

      state.selectedQueue = [];
      els.fileInput.value = "";
      renderSelectedQueue();

      await refreshFilesFromServer(false);

      const msg = payload.message || `Uploaded ${uploadedCount} file(s) successfully.`;
      showToast(msg, "success");
      addNotification(msg, "success");

      if (status === 207 && serverErrors.length > 0) {
        const errMsg = `Server skipped ${serverErrors.length} file(s): ${serverErrors[0].error}`;
        showToast(errMsg, "info");
        addNotification(errMsg, "error");
      } else if (invalidCount > 0) {
        showToast(`Skipped ${invalidCount} unsupported or oversized file(s).`, "info");
      }
    } catch (err) {
      if (err.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      els.uploadProgressLabel.textContent = "Upload failed";
      els.uploadProgressSub.textContent = err.message || "Unable to upload files.";
      showToast(err.message || "Upload failed.", "error");
      addNotification(`Upload failed: ${err.message || "Server error"}`, "error");
    } finally {
      state.isUploading = false;
      renderSelectedQueue();
      setTimeout(() => {
        if (!state.isUploading) {
          els.uploadProgressWrap.classList.add("hidden");
        }
      }, 2400);
    }
  }

  /* =========================================================================
     11. File Actions: Preview, Download, Share, Delete
     ========================================================================= */
  async function openPreviewModal(fileId) {
    const file = FileStore.getById(fileId);
    if (!file) return;

    state.activePreviewId = file.id;
    const visual = getFileVisual(file.fileType);
    const previewUrl = file.previewUrl || FileApiService.previewUrl(file.storedFilename);

    els.previewTypeBadge.className = `type-chip ${visual.cls}`;
    els.previewTypeBadge.textContent = visual.label;
    els.previewTitle.textContent = file.originalFilename;
    els.previewMeta.textContent = `${formatBytes(file.fileSize)} · Uploaded ${formatDate(file.uploadDate)}`;
    els.previewContent.textContent = "";

    if (CONFIG.IMAGE_EXTENSIONS.includes(file.fileType)) {
      const img = document.createElement("img");
      img.src = previewUrl;
      img.alt = file.originalFilename;
      els.previewContent.appendChild(img);
    } else if (file.fileType === "pdf") {
      const iframe = document.createElement("iframe");
      iframe.src = previewUrl;
      iframe.title = `Preview of ${file.originalFilename}`;
      els.previewContent.appendChild(iframe);
    } else if (file.fileType === "txt") {
      const pre = document.createElement("pre");
      pre.className = "preview-text";
      pre.textContent = "Loading text preview...";
      els.previewContent.appendChild(pre);
      try {
        const resp = await fetch(previewUrl, { credentials: "same-origin" });
        if (resp.status === 401) {
          window.location.href = "/login.html";
          return;
        }
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const text = await resp.text();
        pre.textContent = text.slice(0, 100000) || "(Empty text file)";
      } catch {
        pre.textContent = "Unable to load text preview from server.";
      }
    }

    els.previewModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closePreviewModal() {
    els.previewModal.classList.add("hidden");
    els.previewContent.textContent = "";
    state.activePreviewId = null;
    document.body.style.overflow = "";
  }

  function downloadFile(fileId) {
    const file = FileStore.getById(fileId);
    if (!file) return;

    const anchor = document.createElement("a");
    anchor.href = file.downloadUrl || FileApiService.downloadUrl(file.storedFilename);
    anchor.download = file.originalFilename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    showToast(`Downloading "${file.originalFilename}"`, "info");
    addNotification(`Downloaded ${file.originalFilename}`, "info");
  }

  function openDeleteModal(fileId) {
    if (fileId === "__ALL__") {
      if (FileStore.files.length === 0) {
        showToast("There are no uploaded files to delete.", "info");
        return;
      }
      state.pendingDeleteId = "__ALL__";
      els.deleteModalTitle.textContent = "Delete all uploaded files?";
      els.deleteModalText.textContent =
        `This will permanently delete all ${FileStore.files.length} file(s) from the server uploads/ folder and SQLite database.`;
      els.confirmDeleteBtn.textContent = "Delete All";
    } else {
      const file = FileStore.getById(fileId);
      if (!file) return;
      state.pendingDeleteId = file.id;
      els.deleteModalTitle.textContent = "Delete this file?";
      els.deleteModalText.textContent = `Are you sure you want to permanently delete "${file.originalFilename}" (${formatBytes(file.fileSize)})?`;
      els.confirmDeleteBtn.textContent = "Delete File";
    }
    els.deleteModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeDeleteModal() {
    els.deleteModal.classList.add("hidden");
    state.pendingDeleteId = null;
    document.body.style.overflow = "";
  }

  async function confirmDelete() {
    if (!state.pendingDeleteId) return;

    const targetId = state.pendingDeleteId;
    els.confirmDeleteBtn.disabled = true;

    try {
      if (targetId === "__ALL__") {
        const snapshot = [...FileStore.files];
        let deletedCount = 0;
        for (const file of snapshot) {
          await FileApiService.deleteFile(file.storedFilename);
          deletedCount += 1;
        }
        closeDeleteModal();
        await refreshFilesFromServer(false);
        const msg = `Deleted ${deletedCount} file(s) from server storage.`;
        showToast(msg, "success");
        addNotification(msg, "info");
        return;
      }

      const file = FileStore.getById(targetId);
      if (!file) {
        closeDeleteModal();
        return;
      }

      const res = await FileApiService.deleteFile(file.storedFilename);
      closeDeleteModal();
      await refreshFilesFromServer(false);
      showToast(res.message || `Deleted "${file.originalFilename}".`, "success");
      addNotification(`Deleted ${file.originalFilename}`, "info");
    } catch (err) {
      closeDeleteModal();
      if (err.status === 401) {
        window.location.href = "/login.html";
        return;
      }
      showToast(err.message || "Failed to delete file.", "error");
    } finally {
      els.confirmDeleteBtn.disabled = false;
    }
  }

  function openShareModal(fileId) {
    const file = FileStore.getById(fileId);
    if (!file) return;
    state.activeShareId = file.id;
    els.shareFileName.textContent = file.originalFilename;
    els.shareToggleInput.checked = file.isShared;
    els.shareLinkInput.value = `${window.location.origin}${FileApiService.downloadUrl(file.storedFilename)}`;
    els.shareModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeShareModal() {
    els.shareModal.classList.add("hidden");
    state.activeShareId = null;
    document.body.style.overflow = "";
  }

  /* =========================================================================
     12. Event Listeners
     ========================================================================= */
  function bindEvents() {
    // Sidebar navigation
    els.navItems.forEach((btn) => {
      btn.addEventListener("click", () => navigateToSection(btn.dataset.section));
    });

    els.brandLinks.forEach((link) => {
      if (link.classList.contains("brand") || link.classList.contains("topbar-brand")) {
        link.addEventListener("click", (e) => {
          e.preventDefault();
          navigateToSection("dashboard");
        });
      }
    });

    // Mobile sidebar controls
    els.menuToggleBtn.addEventListener("click", openMobileSidebar);
    els.closeSidebarBtn.addEventListener("click", closeMobileSidebar);
    els.sidebarOverlay.addEventListener("click", closeMobileSidebar);

    // Upload trigger buttons
    const triggerFilePicker = () => els.fileInput.click();
    els.sidebarUploadBtn.addEventListener("click", () => {
      closeMobileSidebar();
      triggerFilePicker();
    });
    els.headerUploadBtn.addEventListener("click", triggerFilePicker);
    els.browseFilesBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      triggerFilePicker();
    });

    els.uploadDropzone.addEventListener("click", triggerFilePicker);
    els.uploadDropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        triggerFilePicker();
      }
    });

    // Drag & Drop events
    ["dragenter", "dragover"].forEach((evtName) => {
      els.uploadDropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.uploadDropzone.classList.add("drag-over");
      });
    });

    ["dragleave", "drop"].forEach((evtName) => {
      els.uploadDropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.uploadDropzone.classList.remove("drag-over");
      });
    });

    els.uploadDropzone.addEventListener("drop", (e) => {
      if (e.dataTransfer && e.dataTransfer.files.length) {
        addFilesToQueue(e.dataTransfer.files);
      }
    });

    els.fileInput.addEventListener("change", (e) => {
      addFilesToQueue(e.target.files);
      e.target.value = "";
    });

    els.clearQueueBtn.addEventListener("click", () => {
      state.selectedQueue = [];
      renderSelectedQueue();
    });
    els.startUploadBtn.addEventListener("click", uploadSelectedFiles);

    // Search
    els.searchInput.addEventListener("input", () => {
      state.searchQuery = els.searchInput.value;
      els.clearSearchBtn.classList.toggle("hidden", !state.searchQuery);
      if (state.activeSection === "settings" && state.searchQuery.trim()) {
        state.activeSection = "my-files";
        renderSectionVisibility();
      }
      renderFilesSection();
    });

    els.clearSearchBtn.addEventListener("click", () => {
      state.searchQuery = "";
      els.searchInput.value = "";
      els.clearSearchBtn.classList.add("hidden");
      renderFilesSection();
      els.searchInput.focus();
    });

    // Filter & Sort
    els.typeFilterSelect.addEventListener("change", () => {
      state.typeFilter = els.typeFilterSelect.value;
      renderFilesSection();
    });

    els.sortSelect.addEventListener("change", () => {
      state.sortOrder = els.sortSelect.value;
      renderFilesSection();
    });

    els.resetFiltersBtn.addEventListener("click", () => {
      state.searchQuery = "";
      state.typeFilter = "all";
      els.searchInput.value = "";
      els.typeFilterSelect.value = "all";
      els.clearSearchBtn.classList.add("hidden");
      renderFilesSection();
    });

    // Layout Toggle
    els.listViewBtn.addEventListener("click", () => setViewMode("list"));
    els.gridViewBtn.addEventListener("click", () => setViewMode("grid"));

    // Empty state CTA
    els.emptyStateBtn.addEventListener("click", () => {
      if (state.searchQuery.trim() || state.typeFilter !== "all") {
        els.resetFiltersBtn.click();
      } else if (state.activeSection === "shared") {
        navigateToSection("my-files");
      } else {
        triggerFilePicker();
      }
    });

    // Notifications popover
    els.notificationBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = els.notificationPanel.classList.contains("hidden");
      closePopovers();
      if (willOpen) {
        els.notificationPanel.classList.remove("hidden");
        els.notificationBtn.setAttribute("aria-expanded", "true");
        state.hasUnreadNotifs = false;
        renderNotifications();
      }
    });

    els.clearNotificationsBtn.addEventListener("click", () => {
      state.notifications = [];
      state.hasUnreadNotifs = false;
      renderNotifications();
    });

    // Profile popover
    els.profileBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = els.profileMenu.classList.contains("hidden");
      closePopovers();
      if (willOpen) {
        els.profileMenu.classList.remove("hidden");
        els.profileBtn.setAttribute("aria-expanded", "true");
      }
    });

    els.profileSettingsBtn.addEventListener("click", () => {
      closePopovers();
      navigateToSection("settings");
    });

    const handleRefreshFromServer = async () => {
      closePopovers();
      await refreshFilesFromServer(true);
    };

    els.profileResetDemoBtn.addEventListener("click", handleRefreshFromServer);
    els.restoreDemoBtn.addEventListener("click", handleRefreshFromServer);

    els.clearAllDemoBtn.addEventListener("click", () => openDeleteModal("__ALL__"));

    els.quotaSelect.addEventListener("change", () => {
      FileStore.setQuota(els.quotaSelect.value);
      renderStorageStats();
      showToast(`Display storage quota updated to ${formatBytes(Number(els.quotaSelect.value))}.`, "info");
    });

    // Preview Modal
    els.closePreviewBtn.addEventListener("click", closePreviewModal);
    els.previewDownloadBtn.addEventListener("click", () => {
      if (state.activePreviewId) downloadFile(state.activePreviewId);
    });
    els.previewModal.addEventListener("click", (e) => {
      if (e.target === els.previewModal) closePreviewModal();
    });

    // Delete Modal
    els.cancelDeleteBtn.addEventListener("click", closeDeleteModal);
    els.confirmDeleteBtn.addEventListener("click", confirmDelete);
    els.deleteModal.addEventListener("click", (e) => {
      if (e.target === els.deleteModal) closeDeleteModal();
    });

    // Share Modal
    els.closeShareBtn.addEventListener("click", closeShareModal);
    els.shareModal.addEventListener("click", (e) => {
      if (e.target === els.shareModal) closeShareModal();
    });

    els.shareToggleInput.addEventListener("change", async () => {
      if (!state.activeShareId) return;
      const desired = els.shareToggleInput.checked;
      try {
        const res = await FileApiService.toggleShare(state.activeShareId, desired);
        await refreshFilesFromServer(false);
        showToast(res.message || "Share status updated.", "info");
        addNotification(res.message || "Updated file sharing status.", "info");
      } catch (err) {
        els.shareToggleInput.checked = !desired;
        if (err.status === 401) {
          window.location.href = "/login.html";
          return;
        }
        showToast(err.message || "Unable to update share status.", "error");
      }
    });

    els.copyShareLinkBtn.addEventListener("click", async () => {
      const value = els.shareLinkInput.value;
      try {
        await navigator.clipboard.writeText(value);
        showToast("Download link copied to clipboard.", "success");
      } catch {
        els.shareLinkInput.select();
        document.execCommand("copy");
        showToast("Download link copied to clipboard.", "success");
      }
    });

    // Close popovers when clicking outside
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".popover-anchor")) {
        closePopovers();
      }
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closePopovers();
        closePreviewModal();
        closeDeleteModal();
        closeShareModal();
        closeMobileSidebar();
      } else if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        e.preventDefault();
        els.searchInput.focus();
      }
    });
  }

  /* =========================================================================
     13. Flask Session Authentication & Admin API Client
         NOTE: Uses real backend APIs backed by SQLite (database.db).
     ========================================================================= */
  const AuthApiService = {
    async request(url, options = {}) {
      const response = await fetch(url, {
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
        ...options,
      });

      let payload = {};
      try {
        payload = await response.json();
      } catch {
        payload = {};
      }

      if (!response.ok) {
        const err = new Error(payload.error || `Request failed (${response.status})`);
        err.status = response.status;
        err.payload = payload;
        throw err;
      }
      return payload;
    },

    me() {
      return this.request("/api/auth/me", { method: "GET" });
    },

    login(email, password) {
      return this.request("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
    },

    register(fullName, email, password, confirmPassword) {
      return this.request("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          full_name: fullName,
          email,
          password,
          confirm_password: confirmPassword,
        }),
      });
    },

    adminLogin(email, password) {
      return this.request("/api/auth/admin-login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
    },

    logout() {
      return this.request("/api/auth/logout", { method: "POST" });
    },

    listApproved() {
      return this.request("/api/admin/approved-emails", { method: "GET" });
    },

    addApproved(email, fullName) {
      return this.request("/api/admin/approved-emails", {
        method: "POST",
        body: JSON.stringify({ email, full_name: fullName }),
      });
    },

    toggleApproved(entryId) {
      return this.request(`/api/admin/approved-emails/${entryId}/toggle`, {
        method: "PATCH",
      });
    },

    removeApproved(entryId) {
      return this.request(`/api/admin/approved-emails/${entryId}`, {
        method: "DELETE",
      });
    },
  };

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  }

  function getInitials(name, email) {
    const source = (name || email || "CV").trim();
    const parts = source.split(/[\s._@-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return source.slice(0, 2).toUpperCase();
  }

  function wirePasswordToggle(btnId, inputId) {
    const btn = document.getElementById(btnId);
    const input = document.getElementById(inputId);
    if (!btn || !input) return;

    const eyeOpen = '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>';
    const eyeOff = '<path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a21.8 21.8 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 5c6.5 0 10 7 10 7a21.8 21.8 0 0 1-3.17 4.49M1 1l22 22M9.88 9.88a3 3 0 1 0 4.24 4.24"/>';

    btn.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.setAttribute("aria-pressed", String(!showing));
      btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      btn.textContent = "";
      btn.appendChild(createSvg(showing ? eyeOpen : eyeOff, "0 0 24 24", "1.9"));
    });
  }

  function showAuthAlert(el, message, type = "error") {
    if (!el) return;
    el.textContent = message;
    el.className = `auth-alert${type === "success" ? " success" : ""}`;
    el.classList.remove("hidden");
  }

  function hideAuthAlert(el) {
    if (!el) return;
    el.classList.add("hidden");
    el.textContent = "";
  }

  async function bindDashboardAuthHeader() {
    const setElText = (id, text) => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    };

    try {
      const data = await AuthApiService.me();
      const user = data.user;
      if (user) {
        const displayName = user.full_name || "User";
        const displayEmail = user.email || "";
        const initials = getInitials(displayName, displayEmail);

        setElText("topbarUserAvatar", initials);
        setElText("topbarUserName", displayName);
        setElText("topbarUserEmail", displayEmail);
        setElText("profileCardAvatar", initials);
        setElText("profileCardName", displayName);
        setElText("profileCardEmail", displayEmail);

        // Reveal Admin Dashboard link ONLY for authenticated administrators
        const adminLink = document.getElementById("profileAdminLink");
        if (adminLink) {
          adminLink.classList.toggle("hidden", user.role !== "admin");
        }
      }
    } catch (err) {
      if (err.status === 401) {
        window.location.href = "/login.html";
        return false;
      }
    }

    const handleLogout = async () => {
      try {
        await AuthApiService.logout();
      } catch {
        // Proceed to login even if request fails
      }
      showToast("Logged out successfully.", "info");
      setTimeout(() => {
        window.location.href = "/login.html";
      }, 200);
    };

    document.getElementById("topbarLogoutBtn")?.addEventListener("click", handleLogout);
    document.getElementById("profileLogoutBtn")?.addEventListener("click", handleLogout);
    return true;
  }

  /* =========================================================================
     14. Page Initializers (Shared script.js across all 5 pages)
     ========================================================================= */
  async function initUserDashboard() {
    bindEvents();
    renderAll();
    const ok = await bindDashboardAuthHeader();
    if (ok === false) return;
    await refreshFilesFromServer(false);
    addNotification("Connected to CloudVault server storage (Flask + SQLite).", "info");
  }

  function initUserLoginPage() {
    const form = document.getElementById("userLoginForm");
    const emailInput = document.getElementById("userEmailInput");
    const passwordInput = document.getElementById("userPasswordInput");
    const submitBtn = document.getElementById("userLoginBtn");
    const alertBox = document.getElementById("userLoginAlert");

    wirePasswordToggle("toggleUserPasswordBtn", "userPasswordInput");

    const forgotBtn = document.getElementById("forgotPasswordBtn");
    const forgotModal = document.getElementById("forgotPasswordModal");
    const forgotForm = document.getElementById("forgotPasswordForm");
    const forgotEmailInput = document.getElementById("forgotEmailInput");
    const closeForgot = () => forgotModal?.classList.add("hidden");

    forgotBtn?.addEventListener("click", () => {
      forgotEmailInput.value = emailInput.value.trim();
      forgotModal.classList.remove("hidden");
      forgotEmailInput.focus();
    });
    document.getElementById("closeForgotModalBtn")?.addEventListener("click", closeForgot);
    document.getElementById("cancelForgotBtn")?.addEventListener("click", closeForgot);
    forgotModal?.addEventListener("click", (e) => {
      if (e.target === forgotModal) closeForgot();
    });

    forgotForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const targetEmail = forgotEmailInput.value.trim();
      if (!isValidEmail(targetEmail)) {
        showToast("Please enter a valid email address.", "error");
        return;
      }
      closeForgot();
      showAuthAlert(
        alertBox,
        `Reset request noted for ${targetEmail}. Please contact your administrator for account assistance.`,
        "success"
      );
    });

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAuthAlert(alertBox);

      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;

      if (!isValidEmail(email)) {
        showAuthAlert(alertBox, "Please enter a valid email address.");
        emailInput.focus();
        return;
      }
      if (!password) {
        showAuthAlert(alertBox, "Please enter your password.");
        passwordInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Signing in...";
      try {
        const res = await AuthApiService.login(email, password);
        showToast(res.message || "Signed in successfully.", "success");
        window.location.href = res.redirect || "/";
      } catch (err) {
        showAuthAlert(alertBox, err.message || "Unable to sign in.");
        submitBtn.disabled = false;
        submitBtn.textContent = "Sign in to CloudVault";
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeForgot();
    });
  }

  function initRegisterPage() {
    const form = document.getElementById("registerForm");
    const nameInput = document.getElementById("regNameInput");
    const emailInput = document.getElementById("regEmailInput");
    const passwordInput = document.getElementById("regPasswordInput");
    const confirmInput = document.getElementById("regConfirmInput");
    const submitBtn = document.getElementById("registerBtn");
    const alertBox = document.getElementById("registerAlert");

    wirePasswordToggle("toggleRegPasswordBtn", "regPasswordInput");
    wirePasswordToggle("toggleRegConfirmBtn", "regConfirmInput");

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAuthAlert(alertBox);

      const fullName = nameInput.value.trim();
      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;
      const confirmPassword = confirmInput.value;

      if (!isValidEmail(email)) {
        showAuthAlert(alertBox, "Please enter a valid approved email address.");
        emailInput.focus();
        return;
      }
      if (password.length < 8) {
        showAuthAlert(alertBox, "Password must be at least 8 characters long.");
        passwordInput.focus();
        return;
      }
      if (password !== confirmPassword) {
        showAuthAlert(alertBox, "Passwords do not match.");
        confirmInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Creating account...";
      try {
        const res = await AuthApiService.register(fullName, email, password, confirmPassword);
        showAuthAlert(alertBox, res.message || "Account created! Redirecting to Sign in...", "success");
        showToast("Account registered successfully.", "success");
        form.reset();
        setTimeout(() => {
          window.location.href = "/login.html";
        }, 1200);
      } catch (err) {
        showAuthAlert(alertBox, err.message || "Registration failed.");
        submitBtn.disabled = false;
        submitBtn.textContent = "Create CloudVault Account";
      }
    });
  }

  function initAdminLoginPage() {
    const form = document.getElementById("adminLoginForm");
    const emailInput = document.getElementById("adminEmailInput");
    const passwordInput = document.getElementById("adminPasswordInput");
    const submitBtn = document.getElementById("adminLoginBtn");
    const alertBox = document.getElementById("adminLoginAlert");

    wirePasswordToggle("toggleAdminPasswordBtn", "adminPasswordInput");

    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      hideAuthAlert(alertBox);

      const email = emailInput.value.trim().toLowerCase();
      const password = passwordInput.value;

      if (!isValidEmail(email)) {
        showAuthAlert(alertBox, "Please enter a valid administrator email address.");
        emailInput.focus();
        return;
      }
      if (!password) {
        showAuthAlert(alertBox, "Please enter the administrator password.");
        passwordInput.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = "Verifying...";
      try {
        const res = await AuthApiService.adminLogin(email, password);
        showToast(res.message || "Administrator login successful.", "success");
        window.location.href = res.redirect || "/admin.html";
      } catch (err) {
        showAuthAlert(alertBox, err.message || "Administrator login failed.");
        submitBtn.disabled = false;
        submitBtn.textContent = "Sign in as Admin";
      }
    });
  }

  function initAdminDashboard() {
    let allApprovedUsers = [];
    let currentAdminEmail = "";
    let pendingRemoveId = null;

    const adminEmailEl = document.getElementById("adminLoggedInEmail");
    const adminNameEl = document.getElementById("adminDisplayName");
    const adminAvatarEl = document.getElementById("adminAvatarInitials");

    const adminSidebar = document.getElementById("adminSidebar");
    const adminOverlay = document.getElementById("adminSidebarOverlay");
    const openAdminNav = () => {
      adminSidebar?.classList.add("open");
      adminOverlay?.classList.add("open");
    };
    const closeAdminNav = () => {
      adminSidebar?.classList.remove("open");
      adminOverlay?.classList.remove("open");
    };

    document.getElementById("adminMenuToggleBtn")?.addEventListener("click", openAdminNav);
    document.getElementById("closeAdminSidebarBtn")?.addEventListener("click", closeAdminNav);
    adminOverlay?.addEventListener("click", closeAdminNav);

    const handleAdminLogout = async () => {
      try {
        await AuthApiService.logout();
      } catch {
        // Proceed to admin login
      }
      showToast("Logged out of Admin Console.", "info");
      setTimeout(() => {
        window.location.href = "/admin-login.html";
      }, 200);
    };

    document.getElementById("adminLogoutBtn")?.addEventListener("click", handleAdminLogout);
    document.getElementById("adminSidebarLogoutBtn")?.addEventListener("click", handleAdminLogout);

    const searchInput = document.getElementById("adminUserSearchInput");
    const statusFilter = document.getElementById("adminStatusFilter");
    const tbody = document.getElementById("adminUsersTableBody");
    const tableWrap = document.getElementById("adminTableWrap");
    const emptyState = document.getElementById("adminEmptyState");
    const totalEl = document.getElementById("adminTotalUsers");
    const activeEl = document.getElementById("adminActiveUsers");
    const inactiveEl = document.getElementById("adminInactiveUsers");
    const sidebarCountEl = document.getElementById("adminSidebarUserCount");
    const visibleCountEl = document.getElementById("adminVisibleUsersCount");

    const addUserForm = document.getElementById("addUserForm");
    const newNameInput = document.getElementById("newUserNameInput");
    const newEmailInput = document.getElementById("newUserEmailInput");

    const removeModal = document.getElementById("removeUserModal");
    const removeModalText = document.getElementById("removeUserModalText");

    const closeRemoveModal = () => {
      removeModal?.classList.add("hidden");
      pendingRemoveId = null;
      document.body.style.overflow = "";
    };

    const openRemoveModal = (user) => {
      pendingRemoveId = user.id;
      removeModalText.textContent = `Remove "${user.email}" from approved emails and deactivate any matching user account?`;
      removeModal.classList.remove("hidden");
      document.body.style.overflow = "hidden";
    };

    function applyAdminStats(stats) {
      totalEl.textContent = stats.total;
      activeEl.textContent = stats.active;
      inactiveEl.textContent = stats.inactive;
      sidebarCountEl.textContent = stats.total;
    }

    function renderAdminUsers() {
      const query = (searchInput?.value || "").trim().toLowerCase();
      const statusVal = statusFilter?.value || "all";

      const filtered = allApprovedUsers.filter((user) => {
        if (statusVal !== "all" && user.status !== statusVal) return false;
        if (
          query &&
          !user.email.toLowerCase().includes(query) &&
          !(user.full_name || "").toLowerCase().includes(query)
        ) {
          return false;
        }
        return true;
      });

      visibleCountEl.textContent = `${filtered.length} ${filtered.length === 1 ? "user" : "users"}`;
      const isEmpty = filtered.length === 0;
      tableWrap.classList.toggle("hidden", isEmpty);
      emptyState.classList.toggle("hidden", !isEmpty);
      tbody.textContent = "";

      for (const user of filtered) {
        const isActive = user.status === "active";
        const isSelfAdmin = user.email === currentAdminEmail;
        const tr = document.createElement("tr");

        // User cell
        const tdUser = document.createElement("td");
        const cell = document.createElement("div");
        cell.className = "file-cell";

        const avatar = document.createElement("span");
        avatar.className = `user-avatar-sm${isActive ? "" : " inactive"}`;
        avatar.textContent = getInitials(user.full_name, user.email);

        const copy = document.createElement("div");
        copy.className = "file-name-wrap";

        const nameRow = document.createElement("div");
        nameRow.className = "file-name-row";

        const nameEl = document.createElement("strong");
        nameEl.className = "file-name-btn";
        nameEl.textContent = user.full_name || user.email.split("@")[0];
        nameRow.appendChild(nameEl);

        if (user.user_role === "admin") {
          const roleTag = document.createElement("span");
          roleTag.className = "shared-tag";
          roleTag.textContent = "Admin";
          nameRow.appendChild(roleTag);
        } else if (user.registered) {
          const regTag = document.createElement("span");
          regTag.className = "shared-tag";
          regTag.textContent = "Registered";
          nameRow.appendChild(regTag);
        }

        const emailEl = document.createElement("span");
        emailEl.className = "file-sub-label";
        emailEl.textContent = user.email;

        copy.appendChild(nameRow);
        copy.appendChild(emailEl);
        cell.appendChild(avatar);
        cell.appendChild(copy);
        tdUser.appendChild(cell);

        // Status cell
        const tdStatus = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = `user-status-pill ${isActive ? "active" : "inactive"}`;
        pill.textContent = isActive ? "Active" : "Inactive";
        tdStatus.appendChild(pill);

        // Date cell
        const tdDate = document.createElement("td");
        tdDate.className = "tabular";
        tdDate.textContent = formatDate(user.created_at);

        // Actions cell
        const tdActions = document.createElement("td");
        tdActions.className = "text-right";
        const actionsWrap = document.createElement("div");
        actionsWrap.className = "admin-row-actions";

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "btn btn-secondary btn-sm";
        toggleBtn.textContent = isActive ? "Deactivate" : "Activate";
        toggleBtn.disabled = isSelfAdmin;
        if (isSelfAdmin) {
          toggleBtn.title = "You cannot deactivate your own admin account";
        }
        toggleBtn.addEventListener("click", async () => {
          toggleBtn.disabled = true;
          try {
            const res = await AuthApiService.toggleApproved(user.id);
            allApprovedUsers = res.users;
            applyAdminStats(res.stats);
            renderAdminUsers();
            showToast(res.message, "info");
          } catch (err) {
            toggleBtn.disabled = false;
            showToast(err.message || "Failed to update status.", "error");
          }
        });

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "action-btn delete";
        removeBtn.disabled = isSelfAdmin;
        removeBtn.title = isSelfAdmin
          ? "You cannot remove your own admin email"
          : `Remove ${user.email}`;
        removeBtn.setAttribute("aria-label", `Remove ${user.email}`);
        removeBtn.appendChild(
          createSvg('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>', "0 0 24 24", "1.9")
        );
        removeBtn.addEventListener("click", () => openRemoveModal(user));

        actionsWrap.appendChild(toggleBtn);
        actionsWrap.appendChild(removeBtn);
        tdActions.appendChild(actionsWrap);

        tr.appendChild(tdUser);
        tr.appendChild(tdStatus);
        tr.appendChild(tdDate);
        tr.appendChild(tdActions);
        tbody.appendChild(tr);
      }
    }

    async function loadAdminData() {
      try {
        const meRes = await AuthApiService.me();
        if (meRes.user.role !== "admin") {
          window.location.href = "/";
          return;
        }
        currentAdminEmail = meRes.user.email;
        if (adminEmailEl) adminEmailEl.textContent = meRes.user.email;
        if (adminNameEl) adminNameEl.textContent = meRes.user.full_name || "Administrator";
        if (adminAvatarEl) adminAvatarEl.textContent = getInitials(meRes.user.full_name, meRes.user.email);

        const listRes = await AuthApiService.listApproved();
        allApprovedUsers = listRes.users;
        applyAdminStats(listRes.stats);
        renderAdminUsers();
      } catch (err) {
        if (err.status === 401) {
          window.location.href = "/admin-login.html";
          return;
        }
        if (err.status === 403) {
          window.location.href = "/";
          return;
        }
        showToast(err.message || "Failed to load approved users.", "error");
      }
    }

    addUserForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = newEmailInput.value.trim();
      const name = newNameInput.value.trim();
      if (!isValidEmail(email)) {
        showToast("Please enter a valid email address to approve.", "error");
        newEmailInput.focus();
        return;
      }

      try {
        const res = await AuthApiService.addApproved(email, name);
        newNameInput.value = "";
        newEmailInput.value = "";
        allApprovedUsers = res.users;
        applyAdminStats(res.stats);
        renderAdminUsers();
        showToast(res.message || `Added "${email}" to approved users.`, "success");
      } catch (err) {
        showToast(err.message || "Unable to add approved email.", "error");
      }
    });

    searchInput?.addEventListener("input", renderAdminUsers);
    statusFilter?.addEventListener("change", renderAdminUsers);

    document.getElementById("adminRefreshUsersBtn")?.addEventListener("click", async () => {
      await loadAdminData();
      showToast("Approved users list refreshed.", "info");
    });

    document.getElementById("cancelRemoveUserBtn")?.addEventListener("click", closeRemoveModal);
    removeModal?.addEventListener("click", (e) => {
      if (e.target === removeModal) closeRemoveModal();
    });

    document.getElementById("confirmRemoveUserBtn")?.addEventListener("click", async () => {
      if (!pendingRemoveId) return;
      try {
        const res = await AuthApiService.removeApproved(pendingRemoveId);
        closeRemoveModal();
        allApprovedUsers = res.users;
        applyAdminStats(res.stats);
        renderAdminUsers();
        showToast(res.message || "Approved email removed.", "success");
      } catch (err) {
        closeRemoveModal();
        showToast(err.message || "Unable to remove approved email.", "error");
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeRemoveModal();
        closeAdminNav();
      }
    });

    loadAdminData();
  }

  function init() {
    const page = document.body.dataset.page || "dashboard";
    if (page === "login") {
      initUserLoginPage();
    } else if (page === "register") {
      initRegisterPage();
    } else if (page === "admin-login") {
      initAdminLoginPage();
    } else if (page === "admin") {
      initAdminDashboard();
    } else {
      initUserDashboard();
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
