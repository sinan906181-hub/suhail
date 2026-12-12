import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Ban,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  KeyRound,
  MessageSquareOff,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, ApiError, getAuthToken, resolveApiUrl } from '../../lib/api';
import type { AdminStudentRecord, StudentStatus } from '../../types';
import { Avatar } from '../Avatar';

interface StudentManagementTabProps {
  onDataChanged: () => void;
}

type SortOption = 'created_at' | 'name' | 'admission_number' | 'last_login';

function generateTempPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let result = '';
  const randomValues = new Uint32Array(10);
  crypto.getRandomValues(randomValues);
  for (let i = 0; i < 10; i++) {
    result += chars[randomValues[i] % chars.length];
  }
  return result;
}

async function compressAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const max = 280;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas unavailable'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function StudentManagementTab({ onDataChanged }: StudentManagementTabProps) {
  const [students, setStudents] = useState<AdminStudentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | StudentStatus>('all');
  const [sortBy, setSortBy] = useState<SortOption>('created_at');
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Add / Edit Student Modal
  const [formModalMode, setFormModalMode] = useState<'add' | 'edit' | null>(null);
  const [editingStudent, setEditingStudent] = useState<AdminStudentRecord | null>(null);
  const [fName, setFName] = useState('');
  const [fAdmission, setFAdmission] = useState('');
  const [fUsername, setFUsername] = useState('');
  const [fTempPassword, setFTempPassword] = useState('');
  const [fAvatarUrl, setFAvatarUrl] = useState<string | null>(null);
  const [fStatus, setFStatus] = useState<StudentStatus>('active');
  const [fCanMessage, setFCanMessage] = useState(true);
  const [fInClassGroup, setFInClassGroup] = useState(true);
  const [fForcePwdChange, setFForcePwdChange] = useState(true);
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Disable Account Confirmation Modal
  const [disableConfirmTarget, setDisableConfirmTarget] = useState<AdminStudentRecord | null>(null);
  const [disableLoading, setDisableLoading] = useState(false);

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<AdminStudentRecord | null>(null);
  const [resetPwd, setResetPwd] = useState('');
  const [resetForceChange, setResetForceChange] = useState(true);
  const [resetConfirmed, setResetConfirmed] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Delete Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<AdminStudentRecord | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ students: AdminStudentRecord[] }>(
        `/api/admin/students?q=${encodeURIComponent(search.trim())}&status=${statusFilter}&sort=${sortBy}`
      );
      setStudents(res.students);
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to load students.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, sortBy]);

  useEffect(() => {
    const t = window.setTimeout(loadStudents, 160);
    return () => window.clearTimeout(t);
  }, [loadStudents]);

  function openAddModal() {
    setFormModalMode('add');
    setEditingStudent(null);
    setFName('');
    setFAdmission('');
    setFUsername('');
    setFTempPassword(generateTempPassword());
    setFAvatarUrl(null);
    setFStatus('active');
    setFCanMessage(true);
    setFInClassGroup(true);
    setFForcePwdChange(true);
    setFormError(null);
  }

  function openEditModal(student: AdminStudentRecord) {
    setFormModalMode('edit');
    setEditingStudent(student);
    setFName(student.name);
    setFAdmission(student.admissionNumber);
    setFUsername(student.username);
    setFTempPassword('');
    setFAvatarUrl(student.avatarUrl);
    setFStatus(student.status);
    setFCanMessage(student.canMessage);
    setFInClassGroup(student.inClassGroup);
    setFForcePwdChange(student.mustChangePassword);
    setFormError(null);
  }

  async function handleAvatarPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressAvatar(file);
      setFAvatarUrl(dataUrl);
    } catch {
      setFormError('Invalid profile image.');
    }
  }

  async function handleSaveStudent(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setFormLoading(true);

    try {
      if (formModalMode === 'add') {
        await apiFetch('/api/admin/students', {
          method: 'POST',
          body: JSON.stringify({
            name: fName.trim(),
            admissionNumber: fAdmission.trim(),
            username: fUsername.trim(),
            temporaryPassword: fTempPassword,
            avatarUrl: fAvatarUrl,
            status: fStatus,
            canMessage: fStatus === 'restricted' ? false : fCanMessage,
            inClassGroup: fInClassGroup,
            mustChangePassword: fForcePwdChange,
          }),
        });
        setBannerSuccess(`Student account created successfully for ${fName.trim()} (@${fUsername.trim()}).`);
      } else if (formModalMode === 'edit' && editingStudent) {
        await apiFetch(`/api/admin/students/${editingStudent.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: fName.trim(),
            admissionNumber: fAdmission.trim(),
            username: fUsername.trim(),
            avatarUrl: fAvatarUrl,
            status: fStatus,
            canMessage: fStatus === 'restricted' ? false : fCanMessage,
            inClassGroup: fInClassGroup,
            mustChangePassword: fForcePwdChange,
          }),
        });
        setBannerSuccess(`Updated ${fName.trim()}.`);
      }
      setFormModalMode(null);
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not save student.');
    } finally {
      setFormLoading(false);
    }
  }

  async function handleConfirmDisable() {
    if (!disableConfirmTarget) return;
    setDisableLoading(true);
    setBannerError(null);
    try {
      await apiFetch(`/api/admin/students/${disableConfirmTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'disabled' }),
      });
      setBannerSuccess(`Disabled account for ${disableConfirmTarget.name}.`);
      setDisableConfirmTarget(null);
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to disable student.');
    } finally {
      setDisableLoading(false);
    }
  }

  async function handleEnableStudent(student: AdminStudentRecord) {
    setBannerError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'active', canMessage: true }),
      });
      setBannerSuccess(`Enabled account for ${student.name}.`);
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to enable student.');
    }
  }

  async function handleToggleRestrict(student: AdminStudentRecord) {
    const nextStatus: StudentStatus = student.status === 'restricted' ? 'active' : 'restricted';
    setBannerError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          canMessage: nextStatus === 'active',
        }),
      });
      setBannerSuccess(
        nextStatus === 'restricted'
          ? `Restricted messaging for ${student.name}. They can log in and read only.`
          : `Restored full messaging access for ${student.name}.`
      );
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to update messaging access.');
    }
  }

  async function handleToggleClassGroup(student: AdminStudentRecord) {
    setBannerError(null);
    try {
      await apiFetch(`/api/admin/students/${student.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ inClassGroup: !student.inClassGroup }),
      });
      setBannerSuccess(
        !student.inClassGroup
          ? `Added ${student.name} back to Class Group.`
          : `Removed ${student.name} from Class Group.`
      );
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to update Class Group membership.');
    }
  }

  async function handleResetPasswordSubmit(e: FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    if (resetPwd.length < 8) {
      setResetError('Temporary password must be at least 8 characters.');
      return;
    }
    if (!resetConfirmed) {
      setResetError('Please confirm that you want to reset this password and sign out active sessions.');
      return;
    }
    setResetLoading(true);
    try {
      await apiFetch(`/api/admin/students/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({
          newPassword: resetPwd,
          mustChangePassword: resetForceChange,
        }),
      });
      setBannerSuccess(`Password reset for ${resetTarget.name} (@${resetTarget.username}).`);
      setResetTarget(null);
      await loadStudents();
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : 'Could not reset password.');
    } finally {
      setResetLoading(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleteLoading(true);
    try {
      await apiFetch(`/api/admin/students/${deleteTarget.id}`, { method: 'DELETE' });
      setBannerSuccess(`Permanently deleted ${deleteTarget.name} (@${deleteTarget.username}).`);
      setDeleteTarget(null);
      setDeleteConfirmInput('');
      await loadStudents();
      onDataChanged();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Could not delete student.');
    } finally {
      setDeleteLoading(false);
    }
  }

  async function handleExportCsv() {
    try {
      const token = getAuthToken();
      const res = await fetch(resolveApiUrl('/api/admin/students/export'), {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'magic-chat-students.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setBannerError('Could not export student directory.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Student Accounts
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Create, approve, restrict, disable, and manage student access. Existing passwords are never stored in plain text.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            style={{
              backgroundColor: 'var(--mc-button)',
              color: 'var(--mc-button-text, #FFFFFF)',
            }}
            className="h-10 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Student</span>
          </button>
        </div>
      </div>

      {bannerError && (
        <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-sm text-red-700 dark:text-red-300 flex items-center justify-between">
          <span>{bannerError}</span>
          <button type="button" onClick={() => setBannerError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {bannerSuccess && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
          <span>{bannerSuccess}</span>
          <button type="button" onClick={() => setBannerSuccess(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search, Filter Tabs, and Sort */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, username, or admission number..."
            className="w-full h-10 pl-10 pr-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/30"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl overflow-x-auto">
            {(['all', 'active', 'restricted', 'disabled', 'pending'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-colors whitespace-nowrap cursor-pointer ${
                  statusFilter === tab
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <select
            aria-label="Sort students"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200"
          >
            <option value="created_at">Sort: Created Date</option>
            <option value="name">Sort: Name (A-Z)</option>
            <option value="admission_number">Sort: Admission #</option>
            <option value="last_login">Sort: Last Login</option>
          </select>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Loading student accounts...
          </div>
        ) : students.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              No student accounts found
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
              Add your classroom students to grant them private access to MAGIC CHAT.
            </p>
            <button
              type="button"
              onClick={openAddModal}
              style={{
                backgroundColor: 'var(--mc-button)',
                color: 'var(--mc-button-text, #FFFFFF)',
              }}
              className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
            >
              Create First Student
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-semibold text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Student</th>
                  <th className="py-3 px-4">Admission #</th>
                  <th className="py-3 px-4">Account Status</th>
                  <th className="py-3 px-4">Class Group</th>
                  <th className="py-3 px-4">Last Login</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {students.map((student) => (
                  <tr
                    key={student.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        <Avatar
                          name={student.name}
                          src={student.avatarUrl}
                          size="sm"
                          online={student.online}
                          showPresence={student.status === 'active' || student.status === 'restricted'}
                        />
                        <div className="min-w-0">
                          <p className="font-semibold text-slate-900 dark:text-white truncate">
                            {student.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                            @{student.username}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-xs text-slate-700 dark:text-slate-300">
                      {student.admissionNumber}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-semibold capitalize ${
                          student.status === 'active'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : student.status === 'restricted'
                              ? 'text-amber-600 dark:text-amber-400'
                              : student.status === 'pending'
                                ? 'text-blue-600 dark:text-blue-400'
                                : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {student.status}
                        {student.online && (student.status === 'active' || student.status === 'restricted')
                          ? ' · Online'
                          : ''}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => handleToggleClassGroup(student)}
                        className={`inline-flex items-center gap-1 text-xs font-medium cursor-pointer hover:underline ${
                          student.inClassGroup
                            ? 'text-slate-700 dark:text-slate-300'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>{student.inClassGroup ? 'Member' : 'Removed'}</span>
                      </button>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {student.lastLoginAt
                        ? new Date(student.lastLoginAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : 'Never'}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(student)}
                          title="Edit student"
                          className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setResetTarget(student);
                            setResetPwd(generateTempPassword());
                            setResetForceChange(true);
                            setResetConfirmed(false);
                            setResetError(null);
                          }}
                          title="Reset password"
                          className="p-2 rounded-lg text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <KeyRound className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleRestrict(student)}
                          title={
                            student.status === 'restricted'
                              ? 'Restore messaging'
                              : 'Restrict messaging (read-only)'
                          }
                          className={`p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${
                            student.status === 'restricted'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-500 hover:text-amber-600 dark:text-slate-400'
                          }`}
                        >
                          <MessageSquareOff className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (student.status === 'disabled' || student.status === 'pending') {
                              handleEnableStudent(student);
                            } else {
                              setDisableConfirmTarget(student);
                            }
                          }}
                          title={
                            student.status === 'disabled' || student.status === 'pending'
                              ? 'Enable account'
                              : 'Disable account'
                          }
                          className={`p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer ${
                            student.status === 'disabled' || student.status === 'pending'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500 hover:text-red-600 dark:text-slate-400'
                          }`}
                        >
                          {student.status === 'disabled' || student.status === 'pending' ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : (
                            <Ban className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteTarget(student);
                            setDeleteConfirmInput('');
                          }}
                          title="Delete student permanently"
                          className="p-2 rounded-lg text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Student Modal */}
      {formModalMode && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {formModalMode === 'add' ? 'Add Approved Student' : 'Edit Student Account'}
              </h3>
              <button
                type="button"
                onClick={() => setFormModalMode(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudent} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {formError && (
                <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-sm text-red-700 dark:text-red-300">
                  {formError}
                </div>
              )}

              <div className="flex items-center gap-4">
                <Avatar name={fName || 'Student'} src={fAvatarUrl} size="lg" />
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
                    <Camera className="w-3.5 h-3.5" />
                    <span>Optional Photo</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={handleAvatarPick}
                      className="hidden"
                    />
                  </label>
                  {fAvatarUrl && (
                    <button
                      type="button"
                      onClick={() => setFAvatarUrl(null)}
                      className="text-xs text-red-600 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Student Name
                </label>
                <input
                  type="text"
                  value={fName}
                  onChange={(e) => setFName(e.target.value)}
                  placeholder="e.g. Maya Patel"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Admission Number
                  </label>
                  <input
                    type="text"
                    value={fAdmission}
                    onChange={(e) => setFAdmission(e.target.value)}
                    placeholder="e.g. ADM-2026-001"
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm font-mono-tabular text-slate-900 dark:text-white"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    value={fUsername}
                    onChange={(e) => setFUsername(e.target.value)}
                    placeholder="e.g. maya.patel"
                    className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm font-mono-tabular text-slate-900 dark:text-white"
                    required
                  />
                </div>
              </div>

              {formModalMode === 'add' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Temporary Password (min. 8 characters)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={fTempPassword}
                      onChange={(e) => setFTempPassword(e.target.value)}
                      className="flex-1 h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm font-mono-tabular text-slate-900 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setFTempPassword(generateTempPassword())}
                      className="px-3 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Generate</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Account Status
                  </label>
                  <select
                    value={fStatus}
                    onChange={(e) => {
                      const next = e.target.value as StudentStatus;
                      setFStatus(next);
                      if (next === 'restricted') setFCanMessage(false);
                      else if (next === 'active') setFCanMessage(true);
                    }}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm text-slate-900 dark:text-white"
                  >
                    <option value="active">Active</option>
                    <option value="restricted">Restricted (Read-Only)</option>
                    <option value="disabled">Disabled</option>
                    {fStatus === 'pending' && <option value="pending">Pending</option>}
                  </select>
                </div>

                <div className="flex flex-col justify-end gap-2 pb-1">
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fStatus !== 'restricted' && fCanMessage}
                      disabled={fStatus === 'restricted'}
                      onChange={(e) => setFCanMessage(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span>Allow classroom messaging</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fInClassGroup}
                      onChange={(e) => setFInClassGroup(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span>Include in Class Group</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fForcePwdChange}
                      onChange={(e) => setFForcePwdChange(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300"
                    />
                    <span>Force password change on login</span>
                  </label>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setFormModalMode(null)}
                  className="px-4 h-10 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={formLoading}
                  style={{
                    backgroundColor: 'var(--mc-button)',
                    color: 'var(--mc-button-text, #FFFFFF)',
                  }}
                  className="px-5 h-10 rounded-xl text-sm font-semibold hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  {formLoading ? 'Saving...' : formModalMode === 'add' ? 'Create Student' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Disable Account Confirmation Modal */}
      {disableConfirmTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-6">
            <div className="flex items-center gap-3 mb-2">
              <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Disable Student Account?
              </h3>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed mt-2">
              Disabling <strong>{disableConfirmTarget.name}</strong> (@{disableConfirmTarget.username}) will immediately sign them out and block them from logging in until you re-enable the account.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisableConfirmTarget(null)}
                className="px-4 h-10 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={disableLoading}
                onClick={handleConfirmDisable}
                className="px-4 h-10 rounded-xl text-sm font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 cursor-pointer"
              >
                {disableLoading ? 'Disabling...' : 'Confirm Disable'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Reset Student Password
              </h3>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              Set a new temporary password for <strong>{resetTarget.name}</strong> (@{resetTarget.username}). Their active sessions will be signed out immediately.
            </p>
            {resetError && (
              <div className="mb-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {resetError}
              </div>
            )}
            <form onSubmit={handleResetPasswordSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  New Temporary Password
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={resetPwd}
                    onChange={(e) => setResetPwd(e.target.value)}
                    className="flex-1 h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-sm font-mono-tabular text-slate-900 dark:text-white"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setResetPwd(generateTempPassword())}
                    className="px-3 h-10 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Generate
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resetForceChange}
                    onChange={(e) => setResetForceChange(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300"
                  />
                  <span>Require student to change password on next login</span>
                </label>
                <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resetConfirmed}
                    onChange={(e) => setResetConfirmed(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300"
                  />
                  <span>Confirm resetting password and signing out this student</span>
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 h-10 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetLoading || !resetConfirmed}
                  style={{
                    backgroundColor: 'var(--mc-button)',
                    color: 'var(--mc-button-text, #FFFFFF)',
                  }}
                  className="px-4 h-10 rounded-xl text-sm font-semibold hover:opacity-95 disabled:opacity-50 cursor-pointer"
                >
                  {resetLoading ? 'Resetting...' : 'Set Temporary Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Strong Permanent Deletion Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 rounded-2xl shadow-xl p-6">
            <h3 className="text-base font-bold text-red-700 dark:text-red-400">
              Are you sure you want to permanently delete this student?
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              This will permanently remove <strong>{deleteTarget.name}</strong> and all of their conversations and messages. This action cannot be undone.
            </p>
            <div className="mt-4">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Type <span className="font-mono font-bold">{deleteTarget.username}</span> to confirm:
              </label>
              <input
                type="text"
                value={deleteConfirmInput}
                onChange={(e) => setDeleteConfirmInput(e.target.value)}
                placeholder={deleteTarget.username}
                className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono text-slate-900 dark:text-white"
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteTarget(null);
                  setDeleteConfirmInput('');
                }}
                className="px-4 h-10 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteLoading || deleteConfirmInput.trim() !== deleteTarget.username}
                onClick={handleConfirmDelete}
                className="px-4 h-10 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {deleteLoading ? 'Deleting...' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
