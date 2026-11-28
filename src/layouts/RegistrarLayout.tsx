import { useEffect, useState } from "react";
import { useNavigate, Outlet, Link, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  LogOut,
  Menu,
  X,
  FileText,
  Users,
  FolderOpen,
  FlaskConical,
  Layers,
  GraduationCap,
  ArrowLeftRight,
  ClipboardCheck,
} from "lucide-react";
import { EntityAvatar } from "@/components/EntityAvatar";
import { cn } from "@/lib/utils";
import { useTheme } from "@/contexts/ThemeContext";
import { SERVER_URL } from "@/lib/api";
import IntegratedSystemsNav from "@/components/layout/IntegratedSystemsNav";
import PixelGridBackground from "@/components/layout/PixelGridBackground";
import AccessibilityMenu from "@/components/layout/AccessibilityMenu";
import NotificationBell from "@/components/layout/NotificationBell";
import { useSyncStream } from "@/hooks/useSyncStream";
interface UserData {
  id: string;
  username: string;
  role: string;
  firstName?: string;
  lastName?: string;
  email?: string;
}

interface NavItem {
  name: string;
  href: string;
  icon: any;
  inDevelopment?: boolean;
  disabled?: boolean;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const navigationGroups: NavGroup[] = [
  {
    title: "OPERATIONS",
    items: [
      { name: "Dashboard", href: "/registrar", icon: LayoutDashboard },
    ]
  },
  {
    title: "OFFICIAL ENROLLMENT",
    items: [
      { name: "Section Roster", href: "/registrar/roster", icon: Layers },
    ]
  },
  {
    title: "CLOSING OPERATIONS",
    items: [
      { name: "Term Finalization", href: "/registrar/term-finalization", icon: ClipboardCheck },
      { name: "Remedial", href: "/registrar/remedial", icon: FlaskConical },
      { name: "EOSY", href: "/registrar/eosy", icon: GraduationCap },
    ]
  },
  {
    title: "MANAGEMENT",
    items: [
      { name: "Student Records", href: "/registrar/students", icon: Users },
      { name: "Transferees", href: "/registrar/transferees", icon: ArrowLeftRight },
      { name: "Former Students", href: "/registrar/alumni", icon: GraduationCap },
      { name: "School Forms", href: "/registrar/forms", icon: FolderOpen },
    ]
  }
];

export default function RegistrarLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [user, setUser] = useState<UserData | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const saved = localStorage.getItem('registrarSidebarCollapsed');
    return saved === 'true';
  });
  const { logoUrl, schoolName, currentSchoolYear } = useTheme();
  const { atlasOffline, enrollproOffline, rolloverVersion } = useSyncStream({ notifyOnRollover: true });

  useEffect(() => {
    localStorage.setItem("smart_active_portal", "registrar");
  }, []);

  useEffect(() => {
    const userData = sessionStorage.getItem("user_registrar");

    if (!userData) {
      navigate("/login/registrar");
      return;
    }

    const parsedUser = JSON.parse(userData);
    if (parsedUser.role !== "REGISTRAR") {
      navigate("/login/registrar");
      return;
    }

    setUser(parsedUser);
  }, [navigate]);

  const handleLogout = () => {
    sessionStorage.removeItem("user_registrar");
    sessionStorage.removeItem("token_registrar");
    sessionStorage.removeItem("refreshToken_registrar");
    sessionStorage.removeItem("user");
    sessionStorage.removeItem("token");
    navigate("/login/registrar");
  };

  const toggleSidebarCollapse = () => {
    const newState = !sidebarCollapsed;
    setSidebarCollapsed(newState);
    localStorage.setItem('registrarSidebarCollapsed', String(newState));
  };

  const getCurrentPageTitle = () => {
    for (const group of navigationGroups) {
      const currentNav = group.items.find(nav => 
        location.pathname === nav.href || 
        (nav.href !== "/registrar" && location.pathname.startsWith(nav.href))
      );
      if (currentNav) return currentNav.name;
    }
    return "Dashboard";
  };

  if (!user) return null;

  const userDisplayName = user.firstName && user.lastName 
    ? `${user.firstName} ${user.lastName}` 
    : user.username;

  return (
    <div className="isolate min-h-screen">
      <PixelGridBackground />
      {/* Mobile sidebar backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden transition-opacity"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 bg-[#fafafa] border-r border-slate-200 transition-[width,transform] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] flex flex-col shadow-sm will-change-[width,transform]",
          sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0",
          sidebarCollapsed ? "lg:w-[70px] w-[280px]" : "w-[280px]"
        )}
        style={{ fontFamily: "'DM Sans', 'Poppins', sans-serif" }}
      >
        {/* Logo Header */}
        <div className={cn(
          "h-24 flex items-center overflow-hidden transition-all duration-200",
          sidebarCollapsed ? "px-0 justify-center" : "px-6"
        )}>
          {sidebarCollapsed ? (
            <div
              className="w-12 h-12 rounded-lg bg-white border border-slate-100 shadow-sm flex items-center justify-center overflow-hidden transition-transform duration-200 ease-out p-1 scale-[0.85]"
            >
              {logoUrl ? (
                <img
                  src={logoUrl.startsWith("http") ? logoUrl : `${SERVER_URL}${logoUrl}`}
                  alt="School Logo"
                  className="w-full h-full object-contain"
                />
              ) : (
                <FileText className="w-6 h-6 text-[var(--theme-primary)]" />
              )}
            </div>
          ) : (
            <div className="flex items-center w-full min-w-[240px] transition-all duration-200">
              <div className="w-12 h-12 flex flex-shrink-0 items-center justify-center">
                <div className="w-12 h-12 rounded-lg bg-white border border-slate-100 shadow-sm flex items-center justify-center overflow-hidden p-1">
                  {logoUrl ? (
                    <img
                      src={logoUrl.startsWith("http") ? logoUrl : `${SERVER_URL}${logoUrl}`}
                      alt="School Logo"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <FileText className="w-6 h-6 text-[var(--theme-primary)]" />
                  )}
                </div>
              </div>
              <div className="ml-3 transition-all duration-200 origin-left flex-shrink-0">
                <span className="font-bold text-sm leading-tight tracking-tight uppercase block max-w-[160px] text-[var(--theme-primary)]">
                  {schoolName}
                </span>
              </div>
            </div>
          )}
          <button
            className="lg:hidden ml-auto p-2 rounded-lg hover:bg-slate-100 text-slate-400 transition-colors"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation */}
        <nav className="flex-1 overflow-y-auto py-2 px-3 custom-scrollbar overflow-x-hidden">
          {navigationGroups.map((group) => (
            <div key={group.title} className={cn(sidebarCollapsed ? "border-t border-border/60 mt-1 first:mt-0 first:border-t-0" : "mb-5 first:mt-2")}>
              {!sidebarCollapsed && (
                <span className="px-4 mb-1 text-[0.625rem] font-bold text-[#0F1729]/60 uppercase tracking-normal block whitespace-nowrap">
                  {group.title}
                </span>
              )}
              <div className="space-y-1">
                {group.items.map((item) => {
                  const isActive = !item.disabled && (location.pathname === item.href || 
                    (item.href !== "/registrar" && location.pathname.startsWith(item.href)));
                  
                  const linkContent = (
                    <div className={cn(
                      "flex items-center transition-all duration-200",
                      sidebarCollapsed ? "justify-center" : "w-full"
                    )}>
                      <div className="w-6 h-6 flex flex-shrink-0 items-center justify-center">
                        <item.icon className={cn(
                          "w-5 h-5 transition-colors duration-200",
                          isActive ? "text-white" : "text-[#0F1729]/70 group-hover:text-[#0F1729]"
                        )} strokeWidth={2.2} />
                      </div>
                      <div className={cn(
                        "flex min-w-0 items-center gap-2 transition-[opacity,transform,margin] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] origin-left",
                        sidebarCollapsed ? "opacity-0 scale-90 -translate-x-4 pointer-events-none w-0 m-0" : "opacity-100 scale-100 translate-x-0 ml-4"
                      )}>
                        <span className="truncate whitespace-nowrap">{item.name}</span>
                        {item.inDevelopment && (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase whitespace-nowrap",
                              isActive ? "bg-white/20 text-white/90" : "bg-amber-100 text-amber-700"
                            )}
                          >
                            <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
                            In Dev
                          </span>
                        )}
                      </div>
                    </div>
                  );

                  if (item.disabled) {
                    return (
                      <div
                        key={item.name}
                        className={cn(
                          "flex items-center rounded-full text-[14px] font-medium opacity-40 cursor-not-allowed select-none py-1.5 text-[#0F1729]",
                          sidebarCollapsed ? "px-0 justify-center h-9 w-9 mx-auto" : "px-4"
                        )}
                        title={`${item.name} (Unavailable)`}
                      >
                        {linkContent}
                      </div>
                    );
                  }

                  return (
                    <Link
                      key={item.name}
                      to={item.href}
                      className={cn(
                        "flex items-center rounded-full text-[14px] font-medium transition-all duration-200 group overflow-hidden py-1.5",
                        sidebarCollapsed ? "px-0 justify-center h-9 w-9 mx-auto" : "px-4",
                        isActive 
                          ? "text-white shadow-sm" 
                          : "text-[#0F1729] hover:bg-white/80"
                      )}
                      style={{
                        backgroundColor: isActive ? 'var(--theme-primary)' : 'transparent',
                      }}
                      onClick={() => setSidebarOpen(false)}
                      title={sidebarCollapsed ? item.name : undefined}
                    >
                      {linkContent}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
          <IntegratedSystemsNav collapsed={sidebarCollapsed} portal="registrar" />
        </nav>

        {/* User Profile at Bottom */}
        <div className={cn(
          "p-4 border-t border-slate-100 transition-all duration-200 bg-white/20 overflow-hidden",
          sidebarCollapsed ? "px-2 py-3" : "p-4"
        )}>
          <div className={cn(
            "flex items-center transition-all duration-200 px-1 py-1",
            sidebarCollapsed ? "flex-col gap-1 justify-center" : "w-full"
          )}>
            <div className="w-9 h-9 flex flex-shrink-0 items-center justify-center">
              <EntityAvatar
                entityType="teacher"
                id={user.username}
                alt={user.firstName ? `${user.firstName} ${user.lastName ?? ""}`.trim() : user.username}
                className="w-9 h-9 border border-white shadow-sm transition-transform duration-200"
                style={{ transform: sidebarCollapsed ? 'scale(0.9)' : 'scale(1)' }}
                fallback={user.firstName ? user.firstName.charAt(0).toUpperCase() : user.username.charAt(0).toUpperCase()}
                fallbackClassName="bg-slate-100 text-slate-700 font-bold text-xs uppercase"
              />
            </div>
            <div className={cn(
              "min-w-0 flex-1 items-center justify-between transition-[opacity,transform,margin] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] origin-left",
              sidebarCollapsed ? "hidden" : "flex opacity-100 scale-100 translate-x-0 ml-3"
            )}>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-[#0F1729] truncate leading-none mb-1">{userDisplayName}</p>
                <p className="text-[10px] font-bold text-[#0F1729]/50 truncate uppercase tracking-tight">School Registrar</p>
              </div>
              <button
                onClick={handleLogout}
                className="p-1.5 rounded-lg hover:bg-white hover:text-red-600 text-slate-400 transition-colors duration-200 ml-1"
                title="Sign Out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
            {sidebarCollapsed && (
              <button
                onClick={handleLogout}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors duration-200 hover:bg-white hover:text-red-600"
                title="Sign Out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main content */}
      <div className={cn(
        "transition-[padding] duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] flex flex-col min-h-screen will-change-[padding]",
        sidebarCollapsed ? "lg:pl-[70px]" : "lg:pl-[280px]"
      )}>
        {/* Top navbar */}
        <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 lg:px-6">
          <div className="h-full flex items-center justify-between">
            <div className="flex min-w-0 items-center gap-4">
              <button
                className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 transition-all active:scale-95"
                aria-label="Open navigation"
                onClick={() => {
                  if (window.innerWidth >= 1024) {
                    toggleSidebarCollapse();
                  } else {
                    setSidebarOpen(true);
                  }
                }}
              >
                <Menu className="w-5 h-5" />
              </button>
              
              {/* Page Title */}
              <div className="flex min-w-0 flex-col">
                <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Registrar Portal</span>
                <span className="block truncate text-base font-bold text-slate-900 -mt-1">
                  {getCurrentPageTitle()}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <AccessibilityMenu userId={user.id} />
              <NotificationBell
                portal="registrar"
                userId={user.id}
                atlasOffline={atlasOffline}
                enrollproOffline={enrollproOffline}
              />
              {/* School Year Badge */}
              {currentSchoolYear && (
                <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-bold tracking-wider px-2 py-1 rounded-lg bg-slate-100 text-slate-600">
                  S.Y. {currentSchoolYear}
                </span>
              )}
              {/* User Avatar and Name */}
              <div className="hidden min-[360px]:flex items-center gap-3 pl-3 border-l border-slate-100">
                <div className="hidden sm:flex flex-col items-end mr-1">
                  <span className="text-sm font-bold text-slate-900 leading-none">
                    {user.firstName || user.username}
                  </span>
                  <span className="text-[10px] font-medium text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-md mt-1">
                    Registrar
                  </span>
                </div>
                <EntityAvatar
                  entityType="teacher"
                  id={user.username}
                  alt={user.firstName ? `${user.firstName} ${user.lastName ?? ""}`.trim() : user.username}
                  className="w-9 h-9 ring-2 ring-slate-100 ring-offset-2"
                  fallback={user.firstName ? user.firstName.charAt(0).toUpperCase() : user.username.charAt(0).toUpperCase()}
                  fallbackClassName="bg-slate-200 text-slate-700 text-sm font-bold"
                />
              </div>
            </div>
          </div>
        </header>

        {/* Page content */}
        <main className="p-4 lg:p-8 flex-1">
          <Outlet key={rolloverVersion} />
        </main>
      </div>
    </div>
  );
}
