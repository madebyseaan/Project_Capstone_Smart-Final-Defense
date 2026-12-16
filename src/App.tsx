import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { ThemeProvider } from './contexts/ThemeContext'
import { TextScaleProvider } from './contexts/TextScaleContext'

// Layouts are small and always needed â€” keep eager
import TeacherLayout from './layouts/TeacherLayout'
import RegistrarLayout from './layouts/RegistrarLayout'
import AdminLayout from './layouts/AdminLayout'
import RequireAdvisory from './components/layout/RequireAdvisory'

// Login pages
const LoginPage = lazy(() => import('./pages/LoginPage'))
const AdminLoginPage = lazy(() => import('./pages/AdminLoginPage'))
const RegistrarLoginPage = lazy(() => import('./pages/RegistrarLoginPage'))

// EnrollPro SSO pages (public)
const SsoSessionPage = lazy(() => import('./pages/auth/SsoSessionPage'))
const EnrollProAuthorizePage = lazy(() => import('./pages/auth/EnrollProAuthorizePage'))
const SsoCallbackForwardPage = lazy(() => import('./pages/auth/SsoCallbackForwardPage'))
const SsoErrorPage = lazy(() => import('./pages/auth/SsoErrorPage'))
const AtlasAuthorizePage = lazy(() => import('./pages/auth/AtlasAuthorizePage'))
const AtlasSessionPage = lazy(() => import('./pages/auth/AtlasSessionPage'))
const AtlasReverseSsoErrorPage = lazy(() => import('./pages/auth/AtlasReverseSsoErrorPage'))
const AimsSsoPage = lazy(() => import('./pages/auth/AimsSsoPage'))

// Teacher pages
const TeacherDashboard = lazy(() => import('./pages/teacher/Dashboard'))
const ClassRecordsList = lazy(() => import('./pages/teacher/ClassRecordsList'))
const ClassRecordView = lazy(() => import('./pages/teacher/ClassRecordView'))
const MyAdvisory = lazy(() => import('./pages/teacher/MyAdvisory'))
const StudentGradeProfile = lazy(() => import('./pages/teacher/StudentGradeProfile'))
const Attendance = lazy(() => import('./pages/teacher/Attendance'))
const AttendanceReports = lazy(() => import('./pages/teacher/AttendanceReports'))
const TeacherSchedule = lazy(() => import('./pages/teacher/Schedule'))
const TeacherMyArchives = lazy(() => import('./pages/teacher/TeacherArchives'))
const TeacherArchiveDetail = lazy(() => import('./pages/teacher/TeacherArchiveDetail'))

// Registrar pages
const RegistrarDashboard = lazy(() => import('./pages/registrar/Dashboard'))
const StudentRecords = lazy(() => import('./pages/registrar/StudentRecords'))
const SchoolForms = lazy(() => import('./pages/registrar/SchoolForms'))


const RemedialTracker = lazy(() => import('./pages/registrar/RemedialTracker'))
const SectionRosterViewer = lazy(() => import('./pages/registrar/SectionRosterViewer'))
const TermFinalization = lazy(() => import('./pages/registrar/TermFinalization'))
const EOSYFinalization = lazy(() => import('./pages/registrar/EOSYFinalization'))
const AlumniStudents = lazy(() => import('./pages/registrar/AlumniStudents'))
const Transferees = lazy(() => import('./pages/registrar/Transferees'))
const Sf10RecordsPage = lazy(() => import('./pages/registrar/Sf10RecordsPage'))

// Admin pages
const AdminDashboard = lazy(() => import('./pages/admin/Dashboard'))
const UserManagement = lazy(() => import('./pages/admin/UserManagement'))
const AuditLogs = lazy(() => import('./pages/admin/AuditLogs'))
const GradingConfig = lazy(() => import('./pages/admin/GradingConfig'))
const GradingProfiles = lazy(() => import('./pages/admin/GradingProfiles'))
const TransmutationTable = lazy(() => import('./pages/admin/TransmutationTable'))
const SchoolYears = lazy(() => import('./pages/admin/SchoolYears'))
const TeacherArchives = lazy(() => import('./pages/admin/TeacherArchives'))
const TeacherDepartures = lazy(() => import('./pages/admin/TeacherDepartures'))
const SystemSettings = lazy(() => import('./pages/admin/SystemSettings'))
const ClassAssignments = lazy(() => import('./pages/admin/ClassAssignments'))
const LoadHistory = lazy(() => import('./pages/admin/LoadHistory'))
const EditRequests = lazy(() => import('./pages/admin/EditRequests'))
const SubjectClassification = lazy(() => import('./pages/admin/SubjectClassification'))
const SystemHealth = lazy(() => import('./pages/admin/SystemHealth'))

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-screen bg-background">
      <div className="w-8 h-8 border-4 border-border border-t-primary rounded-full animate-spin" />
    </div>
  )
}

function NotFound() {
  const location = useLocation()
  const signInPath = location.pathname.startsWith('/admin')
    ? '/login/admin'
    : location.pathname.startsWith('/registrar')
      ? '/login/registrar'
      : '/login'

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-2xl font-bold tracking-tight text-foreground">Page not found</h1>
      <p className="text-sm text-muted-foreground">The page you are looking for does not exist.</p>
      <a className="text-sm font-medium text-primary underline" href={signInPath}>
        Go to sign in
      </a>
    </div>
  )
}

function AdminUnknownRoute() {
  let isAdmin = false
  try {
    const raw = sessionStorage.getItem('user_admin')
    if (raw) isAdmin = JSON.parse(raw)?.role === 'ADMIN'
  } catch {
    isAdmin = false
  }
  return <Navigate to={isAdmin ? '/admin' : '/login/admin'} replace />
}

function App() {
  return (
    <ThemeProvider>
      <TextScaleProvider>
      <Suspense fallback={<PageLoader />}>
      <Routes>
        {/* Public routes - Login pages */}
        <Route path="/login" element={<LoginPage />} />
        <Route path="/login/admin" element={<AdminLoginPage />} />
        <Route path="/login/registrar" element={<RegistrarLoginPage />} />

        {/* EnrollPro companion SSO */}
        <Route path="/auth/enrollpro/callback" element={<SsoCallbackForwardPage />} />
        <Route path="/auth/enrollpro/session" element={<SsoSessionPage />} />
        <Route path="/auth/enrollpro/authorize" element={<EnrollProAuthorizePage />} />
        {/* Alias for EnrollPro deployments configured with /auth/sso/authorize */}
        <Route path="/auth/sso/authorize" element={<EnrollProAuthorizePage />} />
        <Route path="/auth/enrollpro/error" element={<SsoErrorPage />} />

        {/* AIMS -> SMART SSO launch */}
        <Route path="/sso/aims" element={<AimsSsoPage />} />

        {/* SMART -> ATLAS admin-only SSO */}
        <Route path="/auth/atlas/authorize" element={<AtlasAuthorizePage />} />
        {/* ATLAS -> SMART reverse SSO */}
        <Route path="/auth/atlas/session" element={<AtlasSessionPage />} />
        <Route path="/auth/atlas/error" element={<AtlasReverseSsoErrorPage />} />
      
      {/* Teacher routes */}
      <Route path="/teacher" element={<TeacherLayout />}>
        <Route index element={<TeacherDashboard />} />
        <Route path="classes" element={<ClassRecordsList />} />
        <Route path="records" element={<ClassRecordsList />} />
        <Route path="records/:classAssignmentId" element={<ClassRecordView />} />
        <Route path="advisory" element={<MyAdvisory />} />
        <Route path="advisory/print" element={<Navigate to="/teacher/advisory?view=printables" replace />} />
        <Route path="advisory/student/:studentId" element={<StudentGradeProfile />} />
        <Route path="attendance" element={<RequireAdvisory><Attendance /></RequireAdvisory>} />
        <Route path="attendance-reports" element={<RequireAdvisory><AttendanceReports /></RequireAdvisory>} />
        <Route path="schedule" element={<TeacherSchedule />} />
        <Route path="archives" element={<TeacherMyArchives />} />
        <Route path="archives/:archiveId" element={<TeacherArchiveDetail />} />
      </Route>

      {/* Registrar routes */}
      <Route path="/registrar" element={<RegistrarLayout />}>
        <Route index element={<RegistrarDashboard />} />
        <Route path="students" element={<StudentRecords />} />
        <Route path="forms" element={<SchoolForms />} />


        <Route path="remedial" element={<RemedialTracker />} />
        <Route path="roster" element={<SectionRosterViewer />} />
        <Route path="term-finalization" element={<TermFinalization />} />
        <Route path="eosy" element={<EOSYFinalization />} />
        <Route path="alumni" element={<AlumniStudents />} />
        <Route path="transferees" element={<Transferees />} />
        <Route path="transferees/:studentId/sf10-records" element={<Sf10RecordsPage />} />
      </Route>

      {/* Admin routes */}
      <Route path="/admin" element={<AdminLayout />}>
        <Route index element={<AdminDashboard />} />
        <Route path="users" element={<UserManagement />} />
        <Route path="logs" element={<AuditLogs />} />
        <Route path="grading" element={<GradingConfig />} />
        <Route path="grading-profiles" element={<GradingProfiles />} />
        <Route path="transmutation" element={<TransmutationTable />} />
        <Route path="school-years" element={<SchoolYears />} />
        <Route path="teacher-archives" element={<TeacherArchives />} />
        <Route path="departures" element={<TeacherDepartures />} />
        <Route path="settings" element={<SystemSettings />} />
        <Route path="health" element={<SystemHealth />} />
        <Route path="assignments" element={<ClassAssignments />} />
        <Route path="load-history" element={<LoadHistory />} />
        <Route path="edit-requests" element={<EditRequests />} />
        <Route path="subject-classification" element={<SubjectClassification />} />
        <Route path="*" element={<AdminUnknownRoute />} />
      </Route>

      {/* Default redirect */}
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
      </Suspense>
      </TextScaleProvider>
    </ThemeProvider>
  )
}

export default App

