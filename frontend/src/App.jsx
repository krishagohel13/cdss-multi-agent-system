import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Bell,
  BookOpen,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  Database,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  Filter,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Stethoscope,
  ThumbsDown,
  ThumbsUp,
  Upload,
  Users,
  X,
} from "lucide-react";

import { useCallback, useEffect, useState } from "react";
import {
  API_BASE,
  analyzeCase,
  fetchCaseDetail,
  fetchCases,
  fetchHealth,
  fetchRagSources,
  fetchRagStatus,
  reviewRagSource,
  searchRagKnowledge,
  submitClinicianReview,
  uploadRagSource,
} from "./api";
import "./App.css";

const navigation = [
  { label: "Dashboard", icon: LayoutDashboard },
  { label: "Patient Cases", icon: Users },
  { label: "Clinical Reports", icon: FileText },
  { label: "Review Queue", icon: ClipboardList },
  { label: "Knowledge Base", icon: BookOpen },
];

function Status({ tone, children }) {
  return (
    <span className={`status ${tone}`}>
      <span />
      {children}
    </span>
  );
}

function SearchBox({ value, onChange, placeholder }) {
  return (
    <div className="search-box">
      <Search size={17} />
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}


function statusMeta(item) {
  const reviewStatus = item.doctor_review_status;
  const processingStatus = item.processing_status;

  if (
    item.privacy_status === "BLOCKED" ||
    processingStatus === "blocked_by_privacy_gate"
  ) {
    return { label: "Privacy Blocked", tone: "warning" };
  }

  if (processingStatus === "approval_in_progress") {
    return { label: "Submitting Clinician Approval", tone: "info" };
  }

  if (processingStatus === "analysis_failed") {
    return { label: "Analysis Submission Failed", tone: "warning" };
  }

  if (processingStatus === "analysis_submitted") {
    return { label: "Approved Â· Analysis Submitted", tone: "success" };
  }

  if (reviewStatus === "clinician_rejected") {
    return { label: "Rejected", tone: "warning" };
  }

  if (reviewStatus === "clinician_needs_more_info") {
    return { label: "More Information Required", tone: "warning" };
  }

  if (reviewStatus === "clinician_approved_with_edits") {
    return { label: "Approved with Edits", tone: "success" };
  }

  if (reviewStatus === "clinician_approved") {
    return { label: "Clinician Approved", tone: "success" };
  }

  if (
    reviewStatus === "pending_clinician_review" ||
    processingStatus === "sanitized_locally"
  ) {
    return { label: "Pending Clinician Review", tone: "warning" };
  }

  if (
    processingStatus === "report_ready" ||
    processingStatus === "partial_report_ready"
  ) {
    return { label: "Report Ready", tone: "success" };
  }

  return {
    label: processingStatus || reviewStatus || "Recorded",
    tone: "info",
  };
}


function formatShortDate(iso) {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function CaseTable({ items, onOpenCase }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Case ID</th>
            <th>Patient ID</th>
            <th>Document</th>
            <th>Privacy</th>
            <th>Updated</th>
            <th>Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {items.length > 0 ? (
            items.map((item) => {
              const meta = statusMeta(item);
              return (
                <tr key={item.case_id}>
                  <td className="id-cell">{item.case_id}</td>
                  <td>{item.patient_id}</td>
                  <td>{item.document_type || item.filename}</td>
                  <td>{item.privacy_status}</td>
                  <td>{formatShortDate(item.updated_at)}</td>
                  <td>
                    <Status tone={meta.tone}>{meta.label}</Status>
                  </td>
                  <td>
                    <button
                      className="table-action"
                      title="View case & report"
                      type="button"
                      onClick={() => onOpenCase(item.case_id)}
                    >
                      <Eye size={16} />
                    </button>
                  </td>
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan="7" className="empty-state">
                No cases found. Upload a synthetic report via New Case to run the pipeline.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function ReportTable({ items, onOpenCase }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Case ID</th>
            <th>Workflow ID</th>
            <th>Patient ID</th>
            <th>Generated</th>
            <th>Review Status</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {items.length > 0 ? (
            items.map((item) => {
              const meta = statusMeta(item);
              return (
                <tr key={item.case_id}>
                  <td className="id-cell">{item.case_id}</td>
                  <td>{item.workflow_id || "-"}</td>
                  <td>{item.patient_id}</td>
                  <td>{formatShortDate(item.updated_at)}</td>
                  <td>
                    <Status tone={meta.tone}>{item.doctor_review_status}</Status>
                  </td>
                  <td>
                    <button
                      className="table-action"
                      title="Open traceable report"
                      type="button"
                      onClick={() => onOpenCase(item.case_id)}
                    >
                      <Eye size={16} />
                    </button>
                  </td>
                </tr>
              );
            })
          ) : (
            <tr>
              <td colSpan="6" className="empty-state">
                No reports generated yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function App() {
  const [activePage, setActivePage] = useState("Dashboard");
  const [search, setSearch] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Live workspace data from privacy-service
  const [backendOnline, setBackendOnline] = useState(false);
  const [n8nUrl, setN8nUrl] = useState("");
  const [cases, setCases] = useState([]);
  const [activities, setActivities] = useState([]);
  const [stats, setStats] = useState({
    total_cases: 0,
    analyses_completed: 0,
    pending_reviews: 0,
    reports_generated: 0,
  });
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [workspaceError, setWorkspaceError] = useState("");

  // Selected case detail & clinician review form
  const [selectedCase, setSelectedCase] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [reviewerId, setReviewerId] = useState("CLINICIAN_01");
  const [reviewDecision, setReviewDecision] = useState("needs_more_info");
  const [clinicianNotes, setClinicianNotes] = useState("");
  const [submittingReview, setSubmittingReview] = useState(false);
  const [reviewStatusMsg, setReviewStatusMsg] = useState("");
  const [reviewErrorMsg, setReviewErrorMsg] = useState("");

  // New case upload form state
  const [reportFile, setReportFile] = useState(null);
  const [patientId, setPatientId] = useState("PATIENT_001");
  const [caseIdInput, setCaseIdInput] = useState("");
  const [requestType, setRequestType] = useState("clinical_analysis");
  const [jurisdiction, setJurisdiction] = useState("India");
  const [uploadError, setUploadError] = useState("");
  const [formErrors, setFormErrors] = useState({});
  const [submittingCase, setSubmittingCase] = useState(false);
  const [submissionMessage, setSubmissionMessage] = useState("");

  // Knowledge Base (RAG) state
  const [ragStats, setRagStats] = useState(null);
  const [ragReviewKey, setRagReviewKey] = useState("");
  const [ragSources, setRagSources] = useState([]);
  const [ragSourcesLoaded, setRagSourcesLoaded] = useState(false);
  const [ragSourcesError, setRagSourcesError] = useState("");
  const [loadingRagSources, setLoadingRagSources] = useState(false);
  const [ragActionMessage, setRagActionMessage] = useState("");

  const [ragPdfFile, setRagPdfFile] = useState(null);
  const [ragTitle, setRagTitle] = useState("");
  const [ragOrg, setRagOrg] = useState("");
  const [ragPubDate, setRagPubDate] = useState("2026-01-01");
  const [ragSourceUrl, setRagSourceUrl] = useState("");
  const [ragDocType, setRagDocType] = useState("clinical_guideline");
  const [ragUploadError, setRagUploadError] = useState("");
  const [ragUploadSuccess, setRagUploadSuccess] = useState("");
  const [uploadingRag, setUploadingRag] = useState(false);

  const [ragQuery, setRagQuery] = useState("");
  const [ragTopK, setRagTopK] = useState(3);
  const [ragSearchResults, setRagSearchResults] = useState(null);
  const [ragSearchError, setRagSearchError] = useState("");
  const [searchingRag, setSearchingRag] = useState(false);

  const refreshWorkspace = useCallback(async () => {
    setLoadingWorkspace(true);
    setWorkspaceError("");
    try {
      const [health, summary] = await Promise.all([fetchHealth(), fetchCases()]);
      setBackendOnline(health?.status === "healthy");
      setN8nUrl(summary?.n8n_orchestrator_url || health?.n8n_orchestrator_url || "");
      setCases(summary?.cases || []);
      setStats(
        summary?.stats || {
          total_cases: 0,
          analyses_completed: 0,
          pending_reviews: 0,
          reports_generated: 0,
        }
      );
      setActivities(summary?.activities || []);
    } catch (err) {
      setBackendOnline(false);
      setWorkspaceError(
        `Privacy Service (${API_BASE}) is offline or unreachable: ${err.message}`
      );
    } finally {
      setLoadingWorkspace(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([fetchHealth(), fetchCases()])
      .then(([health, summary]) => {
        if (!active) return;
        setBackendOnline(health?.status === "healthy");
        setN8nUrl(summary?.n8n_orchestrator_url || health?.n8n_orchestrator_url || "");
        setCases(summary?.cases || []);
        setStats(
          summary?.stats || {
            total_cases: 0,
            analyses_completed: 0,
            pending_reviews: 0,
            reports_generated: 0,
          }
        );
        setActivities(summary?.activities || []);
        setWorkspaceError("");
      })
      .catch((err) => {
        if (!active) return;
        setBackendOnline(false);
        setWorkspaceError(
          `Privacy Service (${API_BASE}) is offline or unreachable: ${err.message}`
        );
      });
    return () => {
      active = false;
    };
  }, []);

  async function openCaseDetail(caseId) {
    setLoadingDetail(true);
    setReviewStatusMsg("");
    setReviewErrorMsg("");
    setClinicianNotes("");
    try {
      const detail = await fetchCaseDetail(caseId);
      setSelectedCase(detail);
      setActivePage("Case Detail");
    } catch (err) {
      setWorkspaceError(err.message);
    } finally {
      setLoadingDetail(false);
    }
  }

  function handleReportSelect(event) {
    const file = event.target.files?.[0] || null;
    setUploadError("");
    setSubmissionMessage("");
    setFormErrors({});

    if (!file) {
      setReportFile(null);
      return;
    }

    const allowedExtensions = /\.(pdf|jpg|jpeg|png)$/i;
    const allowedTypes = ["application/pdf", "image/jpeg", "image/png"];

    if (!allowedTypes.includes(file.type) && !allowedExtensions.test(file.name)) {
      setUploadError("Only PDF, JPG and PNG files are allowed.");
      setReportFile(null);
      event.target.value = "";
      return;
    }

    const maximumSize = 10 * 1024 * 1024;
    if (file.size > maximumSize) {
      setUploadError("File size must be 10 MB or less.");
      setReportFile(null);
      event.target.value = "";
      return;
    }

    setReportFile(file);
  }

  function validateCaseForm() {
    const errors = {};
    if (!reportFile) {
      errors.reportFile = "Please upload a synthetic medical report.";
    }
    if (!patientId.trim()) {
      errors.patientId = "Pseudonymous Patient ID is required (e.g., PATIENT_001).";
    }
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function handleCaseSubmit(event) {
    event.preventDefault();
    setSubmissionMessage("");
    setUploadError("");

    if (!validateCaseForm()) {
      return;
    }

    setSubmittingCase(true);
    try {
      const created = await analyzeCase({
        file: reportFile,
        patientId: patientId.trim(),
        caseId: caseIdInput.trim(),
        requestType,
        jurisdiction: jurisdiction.trim() || "India",
        sendToN8n: false,
      });

      setSubmissionMessage(
        `Processed ${created.case_id} (${created.processing_status}).`
      );
      await refreshWorkspace();
      const detail = await fetchCaseDetail(created.case_id);
      setSelectedCase(detail);
      setActivePage("Case Detail");
      setReportFile(null);
      setCaseIdInput("");
    } catch (err) {
      setUploadError(err.message);
    } finally {
      setSubmittingCase(false);
    }
  }

  async function handleReviewSubmit(event) {
    event.preventDefault();
    if (!selectedCase) return;
    setReviewStatusMsg("");
    setReviewErrorMsg("");

    if (!reviewerId.trim()) {
      setReviewErrorMsg("Reviewer ID is required.");
      return;
    }

    setSubmittingReview(true);
    try {
      const res = await submitClinicianReview(selectedCase.case_id, {
        reviewerId: reviewerId.trim(),
        decision: reviewDecision,
        clinicianNotes: clinicianNotes.trim(),
      });
      setSelectedCase(res.case);
      setReviewStatusMsg(
        `Clinician review recorded (${res.audit?.audit_id || "saved"}).`
      );
      setClinicianNotes("");
      await refreshWorkspace();
    } catch (err) {
      setReviewErrorMsg(err.message);
    } finally {
      setSubmittingReview(false);
    }
  }

  async function loadRagOverview() {
    try {
      const statusData = await fetchRagStatus();
      setRagStats(statusData);
    } catch {
      setRagStats(null);
    }
  }

  async function handleLoadRagSources(event) {
    if (event) event.preventDefault();
    setRagSourcesError("");
    setRagActionMessage("");

    if (!ragReviewKey.trim()) {
      setRagSourcesError("Enter your X-RAG-Review-Key to manage sources.");
      return;
    }

    setLoadingRagSources(true);
    try {
      const [statusData, listData] = await Promise.all([
        fetchRagStatus(),
        fetchRagSources(ragReviewKey.trim()),
      ]);
      setRagStats(statusData);
      setRagSources(listData?.sources || []);
      setRagSourcesLoaded(true);
    } catch (err) {
      setRagSourcesError(err.message);
      setRagSourcesLoaded(false);
    } finally {
      setLoadingRagSources(false);
    }
  }

  function handleRagFileSelect(event) {
    const file = event.target.files?.[0] || null;
    setRagUploadError("");
    setRagUploadSuccess("");

    if (!file) {
      setRagPdfFile(null);
      return;
    }

    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      setRagUploadError("Only PDF files are accepted for RAG ingestion.");
      setRagPdfFile(null);
      event.target.value = "";
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      setRagUploadError("PDF exceeds the 10 MB upload limit.");
      setRagPdfFile(null);
      event.target.value = "";
      return;
    }

    setRagPdfFile(file);
  }

  async function handleRagUpload(event) {
    event.preventDefault();
    setRagUploadError("");
    setRagUploadSuccess("");
    setRagActionMessage("");

    if (!ragReviewKey.trim()) {
      setRagUploadError("Enter your X-RAG-Review-Key above before uploading.");
      return;
    }
    if (!ragPdfFile) {
      setRagUploadError("Please select a guideline PDF file.");
      return;
    }
    if (!ragTitle.trim() || !ragOrg.trim() || !ragPubDate.trim() || !ragSourceUrl.trim()) {
      setRagUploadError("All source metadata fields are required.");
      return;
    }

    setUploadingRag(true);
    try {
      const res = await uploadRagSource({
        file: ragPdfFile,
        sourceTitle: ragTitle.trim(),
        issuingOrganization: ragOrg.trim(),
        publicationDate: ragPubDate.trim(),
        sourceUrl: ragSourceUrl.trim(),
        documentType: ragDocType,
        reviewKey: ragReviewKey.trim(),
      });
      setRagUploadSuccess(
        `Ingested ${res.chunks_created} chunk(s) as pending_review (source_id: ${res.source_id.slice(0, 12)}...). Approve it below to enable retrieval.`
      );
      setRagPdfFile(null);
      setRagTitle("");
      setRagOrg("");
      setRagSourceUrl("");
      await handleLoadRagSources();
    } catch (err) {
      setRagUploadError(err.message);
    } finally {
      setUploadingRag(false);
    }
  }

  async function handleRagApproval(sourceId, approvalStatus) {
    setRagSourcesError("");
    setRagActionMessage("");
    if (!ragReviewKey.trim()) {
      setRagSourcesError("Enter your X-RAG-Review-Key first.");
      return;
    }
    try {
      const res = await reviewRagSource(sourceId, approvalStatus, ragReviewKey.trim());
      setRagActionMessage(
        `Source ${sourceId.slice(0, 12)}... marked ${res.approval_status} (${res.updated_chunks} chunk(s) updated).`
      );
      await handleLoadRagSources();
    } catch (err) {
      setRagSourcesError(err.message);
    }
  }

  async function handleRagSearch(event) {
    event.preventDefault();
    setRagSearchError("");
    if (!ragQuery.trim()) {
      setRagSearchError("Enter a clinical query to search approved sources.");
      return;
    }
    setSearchingRag(true);
    try {
      const res = await searchRagKnowledge({
        query: ragQuery.trim(),
        nResults: ragTopK,
      });
      setRagSearchResults(res);
    } catch (err) {
      setRagSearchError(err.message);
    } finally {
      setSearchingRag(false);
    }
  }

  function openPrintableHtml(htmlContent, reviewStatus) {
  if (!htmlContent) return;

  const statusLabels = {
    clinician_approved: "clinician_approved",
    clinician_approved_with_edits: "clinician_approved_with_edits",
    clinician_rejected: "clinician_rejected",
    clinician_needs_more_info: "clinician_needs_more_info",
  };

  const currentStatus =
    statusLabels[reviewStatus] || reviewStatus || "pending_clinician_review";

  const updatedHtml = htmlContent.replace(
    /pending_clinician_review/g,
    currentStatus
  );

  const blob = new Blob([updatedHtml], {
    type: "text/html;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
}

  const filteredCases = cases.filter((item) =>
    `${item.case_id} ${item.patient_id} ${item.document_type} ${item.processing_status} ${item.doctor_review_status}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  const reportCases = filteredCases.filter((item) => item.has_report);
  const pendingCases = filteredCases.filter((item) =>
    ["pending_clinician_review", "clinician_review_required", "secure_review_required"].includes(
      item.doctor_review_status
    )
  );

  function navigate(page) {
    setActivePage(page);
    setSearch("");
    setSidebarOpen(false);
    setSubmissionMessage("");
    setUploadError("");
    setFormErrors({});
    if (page === "Knowledge Base") {
      loadRagOverview();
    }
  }

  const statCards = [
    {
      label: "Total Cases",
      value: String(stats.total_cases),
      change: "Stored locally (SQLite)",
      icon: Users,
      color: "blue",
    },
    {
      label: "Analyses Completed",
      value: String(stats.analyses_completed),
      change: "n8n pipeline runs",
      icon: BrainCircuit,
      color: "green",
    },
    {
      label: "Pending Reviews",
      value: String(stats.pending_reviews),
      change: "Requires clinician sign-off",
      icon: Clock3,
      color: "orange",
    },
    {
      label: "Reports Generated",
      value: String(stats.reports_generated),
      change: "Traceable JSON + HTML",
      icon: FileText,
      color: "purple",
    },
  ];

  function renderDashboard() {
    return (
      <>
        <section className="welcome-section">
          <div>
            <p className="eyebrow">CLINICAL DECISION SUPPORT WORKSPACE</p>
            <h2>Welcome to Clinisync</h2>
            <p className="welcome-subtitle">
              Local Presidio de-identification paired with the n8n 9-agent
              evidence-linked CDSS pipeline. Synthetic test data only.
            </p>
          </div>

          <div className="action-row">
            <button
              className="secondary-button"
              onClick={refreshWorkspace}
              disabled={loadingWorkspace}
              type="button"
            >
              <RefreshCw size={16} />
              {loadingWorkspace ? "Refreshing..." : "Refresh"}
            </button>
            <button
              className="primary-button"
              onClick={() => navigate("New Case")}
              type="button"
            >
              <Plus size={18} />
              New case
            </button>
          </div>
        </section>

        <section className="stats-grid">
          {statCards.map((stat) => {
            const Icon = stat.icon;
            return (
              <div className="stat-card" key={stat.label}>
                <div className="stat-top">
                  <span>{stat.label}</span>
                  <div className={`stat-icon ${stat.color}`}>
                    <Icon size={19} />
                  </div>
                </div>
                <h3>{stat.value}</h3>
                <p className={`stat-change ${stat.color}`}>{stat.change}</p>
              </div>
            );
          })}
        </section>

        <section className="content-grid">
          <div className="panel cases-panel">
            <div className="panel-header">
              <div>
                <h3>Recent patient cases</h3>
                <p>Latest uploaded synthetic cases</p>
              </div>
              <button
                className="text-button"
                onClick={() => navigate("Patient Cases")}
                type="button"
              >
                View all <ArrowUpRight size={16} />
              </button>
            </div>
            <SearchBox
              value={search}
              onChange={setSearch}
              placeholder="Search cases..."
            />
            <CaseTable items={filteredCases.slice(0, 5)} onOpenCase={openCaseDetail} />
          </div>

          <div className="panel activity-panel">
            <div className="panel-header">
              <div>
                <h3>Recent activity</h3>
                <p>Audit & pipeline events</p>
              </div>
              <Activity size={19} className="activity-heading-icon" />
            </div>

            <div className="activity-list">
              {activities.length > 0 ? (
                activities.slice(0, 6).map((act) => (
                  <div className="activity-item" key={act.id}>
                    <div className={`activity-icon ${act.tone || "blue"}`}>
                      {act.tone === "green" ? (
                        <CheckCircle2 size={18} />
                      ) : act.tone === "orange" ? (
                        <AlertCircle size={18} />
                      ) : (
                        <FileText size={18} />
                      )}
                    </div>
                    <div className="activity-details">
                      <strong>{act.title}</strong>
                      <p>{act.description}</p>
                      <span>{formatShortDate(act.created_at)}</span>
                    </div>
                  </div>
                ))
              ) : (
                <p className="empty-hint">
                  No activity yet. Upload a synthetic PDF or image under New Case.
                </p>
              )}
            </div>
          </div>
        </section>

        <section className="bottom-grid">
          <div className="panel review-panel">
            <div className="review-icon">
              <ClipboardList size={22} />
            </div>
            <div className="review-copy">
              <h3>Clinician review queue</h3>
              <p>
                {stats.pending_reviews} case(s) awaiting mandatory clinician
                review before any report is actionable.
              </p>
            </div>
            <button
              className="secondary-button"
              onClick={() => navigate("Review Queue")}
              type="button"
            >
              Open queue <ArrowUpRight size={16} />
            </button>
          </div>

          <div className="panel system-panel">
            <div className="system-icon">
              <ShieldCheck size={21} />
            </div>
            <div>
              <h3>Integration status</h3>
              <p>
                {backendOnline
                  ? `Connected to Privacy Service (${API_BASE}) â†’ ${n8nUrl || "n8n configured"}`
                  : `Start privacy-service on ${API_BASE} to enable live uploads and reviews.`}
              </p>
              <span className={`system-status ${backendOnline ? "online" : ""}`}>
                <span />
                {backendOnline ? "Privacy Service + n8n Ready" : "Backend Offline"}
              </span>
            </div>
          </div>
        </section>
      </>
    );
  }

  function renderCases() {
    return (
      <>
        <section className="page-intro">
          <div>
            <h2>Patient Cases</h2>
            <p>Browse pseudonymized synthetic cases stored locally.</p>
          </div>
          <button
            className="primary-button"
            onClick={() => navigate("New Case")}
            type="button"
          >
            <Plus size={18} />
            New case
          </button>
        </section>

        <div className="panel">
          <div className="panel-header">
            <div>
              <h3>All patient cases</h3>
              <p>{filteredCases.length} stored case(s)</p>
            </div>
            <Filter size={18} className="activity-heading-icon" />
          </div>
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="Search by case ID, patient ID, document, or status..."
          />
          <CaseTable items={filteredCases} onOpenCase={openCaseDetail} />
        </div>
      </>
    );
  }

  function renderReports() {
    return (
      <>
        <section className="page-intro">
          <div>
            <h2>Clinical Reports</h2>
            <p>Inspect traceable JSON & HTML reports generated by WF_09_Report_Agent.</p>
          </div>
        </section>

        <div className="panel">
          <div className="panel-header">
            <div>
              <h3>Generated reports</h3>
              <p>{reportCases.length} report(s) available</p>
            </div>
            <FileCheck2 size={20} className="activity-heading-icon" />
          </div>
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="Search reports by case ID or patient ID..."
          />
          <ReportTable items={reportCases} onOpenCase={openCaseDetail} />
        </div>
      </>
    );
  }

  function renderReviewQueue() {
    return (
      <>
        <section className="page-intro">
          <div>
            <h2>Review Queue</h2>
            <p>Cases requiring mandatory clinician approval via WF_10_Clinician_Review_Gate.</p>
          </div>
        </section>

        <div className="review-summary">
          <div className="review-summary-icon">
            <Clock3 size={22} />
          </div>
          <div>
            <strong>{pendingCases.length}</strong>
            <span>Pending clinician review</span>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <div>
              <h3>Cases requiring review</h3>
              <p>Click the eye icon to review the report and submit your decision.</p>
            </div>
            <ClipboardCheck size={20} className="activity-heading-icon" />
          </div>
          <SearchBox
            value={search}
            onChange={setSearch}
            placeholder="Search review queue..."
          />
          <CaseTable items={pendingCases} onOpenCase={openCaseDetail} />
        </div>
      </>
    );
  }

  function renderNewCase() {
    return (
      <>
        <section className="page-intro">
          <div>
            <h2>New Clinical Case</h2>
            <p>
              Upload a synthetic PDF or image. Local OCR + Presidio PII redaction
              run first before sanitized facts are sent to n8n.
            </p>
          </div>
        </section>

        <form className="panel case-form" onSubmit={handleCaseSubmit} noValidate>
          <div className="form-section">
            <h3>Case Metadata (Pseudonymous Only)</h3>
            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="patient_id">Pseudonymous Patient ID *</label>
                <input
                  id="patient_id"
                  type="text"
                  value={patientId}
                  onChange={(e) => setPatientId(e.target.value)}
                  placeholder="PATIENT_001"
                />
                {formErrors.patientId && (
                  <span className="field-error">{formErrors.patientId}</span>
                )}
              </div>

              <div className="form-field">
                <label htmlFor="case_id">Case ID (optional â€” auto-generated)</label>
                <input
                  id="case_id"
                  type="text"
                  value={caseIdInput}
                  onChange={(e) => setCaseIdInput(e.target.value)}
                  placeholder="Leave blank to auto-assign CASE-2026-..."
                />
              </div>

              <div className="form-field">
                <label htmlFor="request_type">Request Type</label>
                <select
                  id="request_type"
                  value={requestType}
                  onChange={(e) => setRequestType(e.target.value)}
                >
                  <option value="clinical_analysis">Clinical Analysis</option>
                  <option value="radiology_analysis">Radiology Analysis</option>
                  <option value="report_analysis">Report Analysis</option>
                </select>
              </div>

              <div className="form-field">
                <label htmlFor="jurisdiction">Guideline Jurisdiction</label>
                <input
                  id="jurisdiction"
                  type="text"
                  value={jurisdiction}
                  onChange={(e) => setJurisdiction(e.target.value)}
                  placeholder="India"
                />
              </div>
            </div>
          </div>

          <div className="form-divider" />

          <div className="form-section">
            <h3>Upload Synthetic Medical Report</h3>
            <div className="form-field">
              <label htmlFor="report_file">Medical Report (PDF, JPG or PNG) *</label>
              <input
                id="report_file"
                name="report_file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={handleReportSelect}
              />

              {reportFile && (
                <p className="upload-success">
                  <CheckCircle2 size={16} />
                  Selected: {reportFile.name} ({(reportFile.size / 1024 / 1024).toFixed(2)} MB)
                </p>
              )}
              {uploadError && <span className="field-error">{uploadError}</span>}
              {formErrors.reportFile && (
                <span className="field-error">{formErrors.reportFile}</span>
              )}
            </div>
          </div>

          <div className="form-note">
            <ShieldCheck size={18} />
            <span>
              Privacy-first workflow: Use synthetic patient reports only.
              Documents are processed locally. Sanitized case data is sent
              to the n8n pipeline only after clinician approval.
            </span>
          </div>

          <div className="form-footer">
            {submissionMessage && (
              <p className="form-success">
                <CheckCircle2 size={17} />
                {submissionMessage}
              </p>
            )}
            <button
              type="submit"
              className="primary-button"
              disabled={submittingCase || !backendOnline}
            >
              {submittingCase ? (
                <>
                  <Loader2 size={16} className="spin" />
                  Sanitizing document locally...
                </>
              ) : (
                <>
                  <Plus size={17} />
                  Sanitize & Submit for Review
                </>
              )}
            </button>
          </div>
        </form>
      </>
    );
  }

  function renderCaseDetail() {
    if (loadingDetail || !selectedCase) {
      return (
        <div className="panel">
          <p>Loading case details...</p>
        </div>
      );
    }

    const reportEnvelope = selectedCase.report || {};
    const reportData = reportEnvelope.data || {};
    const sanitized = selectedCase.sanitized_payload || {};
    const clinicalData = sanitized.clinical_data || {};
    const analysis = reportData.clinical_analysis || {};
    const evidenceList = reportData.evidence_verification?.claim_verifications || [];
    const draftOptions = reportData.draft_suggestions?.clinician_options || [];
    const componentStatus = reportData.component_status || {};
    const referenceEvidence = Array.isArray(reportEnvelope.reference_evidence)
      ? reportEnvelope.reference_evidence
      : [];
    const referenceEvidenceStatus =
      reportEnvelope.reference_evidence_status || "not_available";
    const meta = statusMeta(selectedCase);

    return (
      <>
        <section className="page-intro">
          <div>
            <button
              className="text-button back-button"
              onClick={() => navigate("Patient Cases")}
              type="button"
            >
              <ArrowLeft size={16} /> Back to Patient Cases
            </button>
            <h2>
              {selectedCase.case_id} Â· {selectedCase.patient_id}
            </h2>
            <p>
              File: {selectedCase.filename} | Workflow ID: {selectedCase.workflow_id || "Local"} |{" "}
              Extraction: {selectedCase.extraction_method || selectedCase.source_type}
            </p>
          </div>

          <div className="action-row">
            <Status tone={meta.tone}>{selectedCase.doctor_review_status}</Status>
            {reportData.report_html && (
              <button
                className="secondary-button"
                onClick={() =>
  openPrintableHtml(reportData.report_html, selectedCase.doctor_review_status)
}
                type="button"
              >
                <ExternalLink size={16} />
                Open Printable Report
              </button>
            )}
          </div>
        </section>

        <div className="notice-panel detail-banner">
          <AlertCircle size={19} />
          <p>
            {reportData.disclaimer ||
              "AI-assisted Clinical Decision Support prototype. Mandatory qualified clinician review required. Must not independently diagnose, prescribe, or authorize treatment."}
          </p>
        </div>

        {selectedCase.error_message && (
          <div className="panel error-banner">
            <strong>Notice:</strong> {selectedCase.error_message}
          </div>
        )}

        <section className="detail-grid">
          <div className="panel">
            <h3>1. Locally Sanitized Clinical Extraction</h3>
            <p className="muted-sub">
              Privacy status: <strong>{selectedCase.privacy_status}</strong>
            </p>
            <div className="kv-list">
              <div>
                <strong>Demographics:</strong>{" "}
                Age {clinicalData.demographics?.age ?? "unspecified"}, Sex{" "}
                {clinicalData.demographics?.sex ?? "unspecified"}
              </div>
              <div>
                <strong>Findings:</strong>{" "}
                {(clinicalData.clinical_findings || []).join("; ") || "None extracted"}
              </div>
              <div>
                <strong>Investigations:</strong>{" "}
                {(clinicalData.investigations || []).join("; ") || "None extracted"}
              </div>
              <div>
                <strong>Missing fields:</strong>{" "}
                {(clinicalData.missing_fields || []).join(", ") || "None"}
              </div>
            </div>
          </div>

          <div className="panel">
            <h3>2. Patient Context & Clinical Analysis</h3>
            <p className="muted-sub">
              Label: <strong>{analysis.classification_label || "analysis_not_confirmed_diagnosis"}</strong>
            </p>
            <div className="kv-list">
              <div>
                <strong>Prior Records:</strong>{" "}
                {reportData.patient_context?.message ||
                  reportData.patient_context?.record_status ||
                  "Unavailable"}
              </div>
              <div>
                <strong>Analysis Summary:</strong>{" "}
                {analysis.case_summary || "No n8n clinical analysis available."}
              </div>
              {Array.isArray(analysis.questions_for_clinician) &&
                analysis.questions_for_clinician.length > 0 && (
                  <div>
                    <strong>Questions for Clinician:</strong>
                    <ul>
                      {analysis.questions_for_clinician.map((q, idx) => (
                        <li key={idx}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}
            </div>
          </div>
        </section>

        <section className="panel detail-section">
          <h3>3. Evidence Verification Gate (5-Level Provenance Check)</h3>
          {evidenceList.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Source ID</th>
                    <th>Status</th>
                    <th>Caveat</th>
                  </tr>
                </thead>
                <tbody>
                  {evidenceList.map((item, idx) => (
                    <tr key={idx}>
                      <td>{item.claim}</td>
                      <td className="id-cell">{item.source_id}</td>
                      <td>
                        <Status
                          tone={
                            item.verification_status === "Supported"
                              ? "success"
                              : item.verification_status === "Partially supported"
                                ? "info"
                                : "warning"
                          }
                        >
                          {item.verification_status}
                        </Status>
                      </td>
                      <td>{item.caveat}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty-hint">No claim verification records attached.</p>
          )}
        </section>

        <section className="detail-grid">
          <div className="panel">
            <h3>4. Draft Options for Clinician Consideration</h3>
            <p className="muted-sub">
              Recommendation status:{" "}
              <strong>{reportData.recommendation_status || "unavailable"}</strong>
            </p>
            {reportData.recommendation_safety_notice && (
              <p className="safety-note">{reportData.recommendation_safety_notice}</p>
            )}
            {draftOptions.length > 0 ? (
              <ul className="options-list">
                {draftOptions.map((opt, idx) => (
                  <li key={idx}>
                    <strong>{opt.option_title}</strong>
                    <p>{opt.rationale}</p>
                    <small>
                      Sources: {(opt.supporting_source_ids || []).join(", ") || "None"} |{" "}
                      Uncertainty: {opt.uncertainty_and_contraindications}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-hint">No draft options generated.</p>
            )}
          </div>

          <div className="panel">
            <h3>5. Component Execution Ledger</h3>
            {Object.keys(componentStatus).length > 0 ? (
              <div className="status-grid">
                {Object.entries(componentStatus).map(([comp, st]) => (
                  <div className="status-chip" key={comp}>
                    <span>{comp}</span>
                    <Status
                      tone={
                        st === "success" ? "success" : st === "partial" ? "info" : "warning"
                      }
                    >
                      {st}
                    </Status>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty-hint">No n8n component status recorded.</p>
            )}
          </div>
        </section>

        <section className="panel detail-section">
          <h3>6. Local RAG Reference Evidence</h3>
          <p className="muted-sub">
            Retrieval status: <strong>{referenceEvidenceStatus}</strong>
          </p>

          {referenceEvidence.length > 0 ? (
            <div className="options-list">
              {referenceEvidence.map((item, idx) => (
                <div className="panel" key={item.record_id || item.source_id || idx}>
                  <h4>{item.source_title || "Untitled reference source"}</h4>
                  <div className="kv-list">
                    <div>
                      <strong>Organization:</strong>{" "}
                      {item.issuing_organization || "Not provided"}
                    </div>
                    <div>
                      <strong>Publication date:</strong>{" "}
                      {item.publication_date || "Not provided"}
                    </div>
                    <div>
                      <strong>Page:</strong> {item.page_number ?? "Not provided"}
                    </div>
                    <div>
                      <strong>Extraction method:</strong>{" "}
                      {item.extraction_method || "Not provided"}
                    </div>
                    <div>
                      <strong>Approval status:</strong>{" "}
                      {item.approval_status || "Not provided"}
                    </div>
                    <div>
                      <strong>Evidence type:</strong>{" "}
                      {item.evidence_type || "Supporting reference"}
                    </div>
                    {Number.isFinite(item.distance) && (
                      <div>
                        <strong>Similarity distance (experimental):</strong>{" "}
                        {item.distance.toFixed(4)}
                      </div>
                    )}
                    {item.source_url && (
                      <div>
                        <strong>Source URL:</strong>{" "}
                        <a href={item.source_url} target="_blank" rel="noopener noreferrer">
                          Open reference source
                        </a>
                      </div>
                    )}
                    <div>
                      <strong>Reference text:</strong>
                      <p>{item.reference_text || "No reference text available."}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty-hint">
              {referenceEvidenceStatus === "no_approved_matches"
                ? "No approved reference sources matched this case."
                : "No local RAG reference evidence is attached to this report."}
            </p>
          )}

          <p className="safety-note">
            Supporting reference material only. It is not a diagnosis or treatment
            recommendation and requires qualified clinician interpretation.
          </p>
        </section>

        <section className="panel detail-section">
          <h3>7. Mandatory Clinician Review Gate (WF_10)</h3>
          <form className="review-form" onSubmit={handleReviewSubmit}>
            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="reviewer_id">Clinician / Reviewer ID *</label>
                <input
                  id="reviewer_id"
                  type="text"
                  value={reviewerId}
                  onChange={(e) => setReviewerId(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="review_decision">Review Decision *</label>
                <select
                  id="review_decision"
                  value={reviewDecision}
                  onChange={(e) => setReviewDecision(e.target.value)}
                >
                  <option value="approved">Approved</option>
                  <option value="approved_with_edits">Approved with Edits</option>
                  <option value="needs_more_info">Needs More Info</option>
                  <option value="rejected">Rejected</option>
                </select>
              </div>
            </div>
            <div className="form-field" style={{ marginTop: 14 }}>
              <label htmlFor="clinician_notes">Clinician Notes / Annotations</label>
              <textarea
                id="clinician_notes"
                rows={3}
                value={clinicianNotes}
                onChange={(e) => setClinicianNotes(e.target.value)}
                placeholder="Enter clinical rationale, edits, or missing-test follow-up..."
              />
            </div>

            {reviewErrorMsg && <p className="field-error">{reviewErrorMsg}</p>}
            {reviewStatusMsg && (
              <p className="form-success">
                <CheckCircle2 size={16} />
                {reviewStatusMsg}
              </p>
            )}

            <div className="form-footer">
              <button
                className="primary-button"
                type="submit"
                disabled={submittingReview}
              >
                {submittingReview ? "Recording in WF_10..." : "Submit Clinician Decision"}
              </button>
            </div>
          </form>

          {Array.isArray(selectedCase.reviews) && selectedCase.reviews.length > 0 && (
            <div className="audit-history">
              <h4>Recorded Review Audit Trail</h4>
              <ul>
                {selectedCase.reviews.map((rev) => (
                  <li key={rev.id}>
                    <strong>{rev.decision}</strong> by {rev.reviewer_id} ({rev.audit_id}) on{" "}
                    {formatShortDate(rev.reviewed_at)}
                    {rev.clinician_notes ? ` â€” "${rev.clinician_notes}"` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </>
    );
  }

  function renderKnowledgeBase() {
    const storedChunks = ragStats?.stats?.stored_chunks ?? ragStats?.health?.stored_chunks ?? "-";
    const vectorStoreName = ragStats?.health?.vector_store || "ChromaDB";

    return (
      <>
        <section className="page-intro">
          <div>
            <h2>Knowledge Base (RAG)</h2>
            <p>
              Upload clinical guideline PDFs locally, approve trusted sources, and
              test semantic retrieval over approved passages only.
            </p>
          </div>

          <button
            className="secondary-button"
            onClick={loadRagOverview}
            type="button"
          >
            <RefreshCw size={16} />
            Refresh Status
          </button>
        </section>

        <section className="stats-grid">
          <div className="stat-card">
            <div className="stat-top">
              <span>Vector Store</span>
              <div className="stat-icon blue">
                <Database size={19} />
              </div>
            </div>
            <h3>{vectorStoreName}</h3>
            <p className="stat-change blue">Local persistent index</p>
          </div>

          <div className="stat-card">
            <div className="stat-top">
              <span>Stored Chunks</span>
              <div className="stat-icon purple">
                <FileText size={19} />
              </div>
            </div>
            <h3>{storedChunks}</h3>
            <p className="stat-change purple">Across all review states</p>
          </div>

          <div className="stat-card">
            <div className="stat-top">
              <span>Retrieval Policy</span>
              <div className="stat-icon green">
                <ShieldCheck size={19} />
              </div>
            </div>
            <h3>Approved Only</h3>
            <p className="stat-change green">Unapproved sources blocked</p>
          </div>

          <div className="stat-card">
            <div className="stat-top">
              <span>Loaded Sources</span>
              <div className="stat-icon orange">
                <BookOpen size={19} />
              </div>
            </div>
            <h3>{ragSourcesLoaded ? ragSources.length : "Locked"}</h3>
            <p className="stat-change orange">Requires X-RAG-Review-Key</p>
          </div>
        </section>

        <section className="panel detail-section">
          <div className="panel-header">
            <div>
              <h3>1. Reviewer Authentication & Source Approval Queue</h3>
              <p>
                Enter your <code>X-RAG-Review-Key</code> to view pending/approved/rejected
                sources and upload new guideline PDFs.
              </p>
            </div>
            <KeyRound size={20} className="activity-heading-icon" />
          </div>

          <form className="rag-auth-row" onSubmit={handleLoadRagSources}>
            <div className="form-field" style={{ flex: 1 }}>
              <label htmlFor="rag_review_key">RAG Reviewer Key (X-RAG-Review-Key)</label>
              <input
                id="rag_review_key"
                type="password"
                value={ragReviewKey}
                onChange={(e) => setRagReviewKey(e.target.value)}
                placeholder="Paste RAG_REVIEW_API_KEY from .env"
              />
            </div>
            <button
              className="primary-button"
              type="submit"
              disabled={loadingRagSources || !backendOnline}
            >
              {loadingRagSources ? "Loading..." : "Load Sources"}
            </button>
          </form>

          {ragSourcesError && <p className="field-error">{ragSourcesError}</p>}
          {ragActionMessage && (
            <p className="form-success" style={{ marginTop: 10 }}>
              <CheckCircle2 size={16} />
              {ragActionMessage}
            </p>
          )}

          {ragSourcesLoaded && (
            <div className="table-wrap" style={{ marginTop: 16 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Organization</th>
                    <th>Date / Type</th>
                    <th>Chunks</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {ragSources.length > 0 ? (
                    ragSources.map((src) => {
                      const tone =
                        src.approval_status === "approved"
                          ? "success"
                          : src.approval_status === "pending_review"
                            ? "info"
                            : "warning";
                      return (
                        <tr key={src.source_id}>
                          <td>
                            <strong>{src.source_title}</strong>
                            <div className="muted-sub" style={{ margin: "2px 0 0" }}>
                              ID: {src.source_id.slice(0, 14)}...
                              {src.source_url && (
                                <>
                                  {" Â· "}
                                  <a
                                    href={src.source_url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="rag-url-link"
                                  >
                                    source
                                  </a>
                                </>
                              )}
                            </div>
                          </td>
                          <td>{src.issuing_organization}</td>
                          <td>
                            {src.publication_date}
                            <div className="muted-sub" style={{ margin: "2px 0 0" }}>
                              {src.document_type}
                            </div>
                          </td>
                          <td>{src.chunk_count}</td>
                          <td>
                            <Status tone={tone}>{src.approval_status}</Status>
                          </td>
                          <td>
                            <div className="rag-inline-actions">
                              <button
                                className="secondary-button"
                                type="button"
                                onClick={() => handleRagApproval(src.source_id, "approved")}
                                disabled={src.approval_status === "approved"}
                                title="Approve source for RAG retrieval"
                              >
                                <ThumbsUp size={14} /> Approve
                              </button>
                              <button
                                className="secondary-button"
                                type="button"
                                onClick={() => handleRagApproval(src.source_id, "rejected")}
                                disabled={src.approval_status === "rejected"}
                                title="Reject source"
                              >
                                <ThumbsDown size={14} /> Reject
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan="6" className="empty-state">
                        No RAG sources indexed yet. Upload a clinical guideline PDF below.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="detail-grid">
          <form className="panel case-form" onSubmit={handleRagUpload} noValidate>
            <div className="panel-header">
              <div>
                <h3>2. Ingest New Guideline PDF</h3>
                <p>Extracted locally (PyMuPDF + OCR) and saved as pending_review.</p>
              </div>
              <Upload size={19} className="activity-heading-icon" />
            </div>

            <div className="form-grid">
              <div className="form-field">
                <label htmlFor="rag_title">Source Title *</label>
                <input
                  id="rag_title"
                  type="text"
                  value={ragTitle}
                  onChange={(e) => setRagTitle(e.target.value)}
                  placeholder="NICE NG12 Lung Cancer Guidance"
                />
              </div>

              <div className="form-field">
                <label htmlFor="rag_org">Issuing Organization *</label>
                <input
                  id="rag_org"
                  type="text"
                  value={ragOrg}
                  onChange={(e) => setRagOrg(e.target.value)}
                  placeholder="NICE / WHO / ICMR"
                />
              </div>

              <div className="form-field">
                <label htmlFor="rag_pub_date">Publication Date *</label>
                <input
                  id="rag_pub_date"
                  type="text"
                  value={ragPubDate}
                  onChange={(e) => setRagPubDate(e.target.value)}
                  placeholder="2023-10-01"
                />
              </div>

              <div className="form-field">
                <label htmlFor="rag_doc_type">Document Type *</label>
                <select
                  id="rag_doc_type"
                  value={ragDocType}
                  onChange={(e) => setRagDocType(e.target.value)}
                >
                  <option value="clinical_guideline">Clinical Guideline</option>
                  <option value="consensus_document">Consensus Document</option>
                  <option value="systematic_review">Systematic Review</option>
                  <option value="reference_document">Reference Document</option>
                </select>
              </div>
            </div>

            <div className="form-field" style={{ marginTop: 14 }}>
              <label htmlFor="rag_source_url">Official Source URL (HTTP/HTTPS) *</label>
              <input
                id="rag_source_url"
                type="url"
                value={ragSourceUrl}
                onChange={(e) => setRagSourceUrl(e.target.value)}
                placeholder="https://www.nice.org.uk/guidance/ng12"
              />
            </div>

            <div className="form-field" style={{ marginTop: 14 }}>
              <label htmlFor="rag_pdf_file">Guideline PDF (max 10 MB) *</label>
              <input
                id="rag_pdf_file"
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleRagFileSelect}
              />
              {ragPdfFile && (
                <p className="upload-success">
                  <CheckCircle2 size={16} />
                  Selected: {ragPdfFile.name} ({(ragPdfFile.size / 1024 / 1024).toFixed(2)} MB)
                </p>
              )}
            </div>

            {ragUploadError && <p className="field-error">{ragUploadError}</p>}
            {ragUploadSuccess && (
              <p className="form-success" style={{ marginTop: 10 }}>
                <CheckCircle2 size={16} />
                {ragUploadSuccess}
              </p>
            )}

            <div className="form-footer">
              <button
                className="primary-button"
                type="submit"
                disabled={uploadingRag || !backendOnline}
              >
                {uploadingRag ? "Ingesting PDF..." : "Ingest Guideline PDF"}
              </button>
            </div>
          </form>

          <div className="panel">
            <div className="panel-header">
              <div>
                <h3>3. Test Approved RAG Retrieval</h3>
                <p>Searches only approved chunks in ChromaDB (distance â‰¤ 1.0).</p>
              </div>
              <Search size={19} className="activity-heading-icon" />
            </div>

            <form className="rag-auth-row" onSubmit={handleRagSearch}>
              <div className="form-field" style={{ flex: 1 }}>
                <label htmlFor="rag_query">Clinical Search Query</label>
                <input
                  id="rag_query"
                  type="text"
                  value={ragQuery}
                  onChange={(e) => setRagQuery(e.target.value)}
                  placeholder="e.g., 12 mm suspicious lung lesion persistent cough"
                />
              </div>
              <div className="form-field" style={{ width: 90 }}>
                <label htmlFor="rag_top_k">Top K</label>
                <select
                  id="rag_top_k"
                  value={ragTopK}
                  onChange={(e) => setRagTopK(Number(e.target.value))}
                >
                  {[1, 2, 3, 5, 10].map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </div>
              <button
                className="primary-button"
                type="submit"
                disabled={searchingRag || !backendOnline}
              >
                {searchingRag ? "Searching..." : "Search"}
              </button>
            </form>

            {ragSearchError && <p className="field-error">{ragSearchError}</p>}

            {ragSearchResults && (
              <div className="rag-results-list">
                <p className="muted-sub">
                  {ragSearchResults.message} ({ragSearchResults.total_results} match(es))
                </p>
                {ragSearchResults.results?.map((hit) => (
                  <div className="rag-result-card" key={hit.id}>
                    <div className="rag-result-header">
                      <strong>{hit.metadata?.source_title || "Approved Source"}</strong>
                      <Status tone="success">
                        dist {Number(hit.distance).toFixed(3)}
                      </Status>
                    </div>
                    <p className="muted-sub" style={{ margin: "4px 0 8px" }}>
                      {hit.metadata?.issuing_organization} Â· Page {hit.metadata?.page_number} Â·{" "}
                      {hit.metadata?.publication_date}
                    </p>
                    <p className="rag-result-text">{hit.document}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </>
    );
  }

  let pageContent;
  if (activePage === "Dashboard") {
    pageContent = renderDashboard();
  } else if (activePage === "Patient Cases") {
    pageContent = renderCases();
  } else if (activePage === "Clinical Reports") {
    pageContent = renderReports();
  } else if (activePage === "Review Queue") {
    pageContent = renderReviewQueue();
  } else if (activePage === "Knowledge Base") {
    pageContent = renderKnowledgeBase();
  } else if (activePage === "Case Detail") {
    pageContent = renderCaseDetail();
  } else {
    pageContent = renderNewCase();
  }

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <button
          className="sidebar-overlay"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-icon">
            <Stethoscope size={23} />
          </div>
          <div>
            <h2>Clinisync</h2>
            <span>Clinical Intelligence</span>
          </div>
          <button
            className="mobile-close"
            aria-label="Close navigation"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <div className="nav-section">
          <p className="nav-heading">WORKSPACE</p>
          {navigation.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                className={`nav-item ${activePage === item.label ? "active" : ""}`}
                onClick={() => navigate(item.label)}
              >
                <Icon size={19} />
                <span>{item.label}</span>
                {item.label === "Review Queue" && (
                  <span className="nav-count">{stats.pending_reviews}</span>
                )}
              </button>
            );
          })}
        </div>

        <div className="sidebar-bottom">
          <div className="security-card">
            <div className="security-icon">
              <ShieldCheck size={19} />
            </div>
            <div>
              <strong>Privacy protected</strong>
              <span>Local OCR + Presidio gate</span>
            </div>
          </div>

          <button
            className="nav-item settings-item"
            onClick={refreshWorkspace}
            type="button"
          >
            <Settings size={19} />
            <span>Sync Backend</span>
          </button>

          <div className="profile">
            <div className="avatar">DR</div>
            <div className="profile-info">
              <strong>Clinician</strong>
              <span>Synthetic Prototype Mode</span>
            </div>
            <ChevronDown size={17} />
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="topbar-left">
            <button
              className="menu-button"
              aria-label="Open navigation"
              onClick={() => setSidebarOpen(true)}
            >
              <Menu size={21} />
            </button>
            <span className="topbar-label">
              {activePage === "Case Detail" && selectedCase
                ? `Case ${selectedCase.case_id}`
                : activePage}
            </span>
          </div>

          <div className="topbar-right">
            <span className="demo-badge">
              {backendOnline ? "Connected Â· Synthetic data only" : "Backend offline"}
            </span>
            <button
              className="notification-button"
              aria-label="Refresh workspace"
              onClick={refreshWorkspace}
              type="button"
            >
              <Bell size={19} />
            </button>
          </div>
        </header>

        <div className="page-content">
          {workspaceError && (
            <div className="panel error-banner" style={{ marginBottom: 18 }}>
              <strong>Connection Warning:</strong> {workspaceError}
            </div>
          )}
          {pageContent}
        </div>

        <footer className="app-footer">
          Clinisync Â· Clinical Decision Support System Prototype (Not for diagnostic or clinical use)
        </footer>
      </main>
    </div>
  );
}

export default App;


