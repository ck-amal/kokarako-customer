import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { DesktopSidebar, MobileHeader } from './components/Sidebar'
import ProtectedRoute from './components/ProtectedRoute'
import { OnboardingProvider } from './contexts/OnboardingContext'
import WelcomeModal from './components/WelcomeModal'
import TourSpotlight from './components/TourSpotlight'
import TourGuide from './components/TourGuide'

// Public pages
import Login        from './pages/Login'
import Signup       from './pages/Signup'
import OrgSetup     from './pages/OrgSetup'
import OrgSelector  from './pages/OrgSelector'
import ChoosePlan   from './pages/ChoosePlan'
import InviteAccept from './pages/InviteAccept'

// Protected pages
import Dashboard       from './pages/Dashboard'
import Farms           from './pages/Farms'
import Batches         from './pages/Batches'
import Procurement     from './pages/Procurement'
import Stock           from './pages/Stock'
import Vendors         from './pages/Vendors'
import Sales           from './pages/Sales'
import CashCollection  from './pages/CashCollection'
import Expenses        from './pages/Expenses'
import BatchReport     from './pages/BatchReport'
import FarmDetail      from './pages/FarmDetail'
import BatchDetail     from './pages/BatchDetail'
import CatalogSettings from './pages/CatalogSettings'
import Suppliers       from './pages/Suppliers'
import SupplierDetail  from './pages/SupplierDetail'
import VendorDetail    from './pages/VendorDetail'
import AccountsPage    from './pages/AccountsPage'
import PLReport        from './pages/PLReport'
import FCRReport       from './pages/FCRReport'
import TrialBalance    from './pages/TrialBalance'
import GrowingFees         from './pages/GrowingFees'
import GrowingFeeSettings  from './pages/GrowingFeeSettings'
import Profile             from './pages/Profile'
import FixedAssets         from './pages/FixedAssets'
import Visits             from './pages/Visits'
import RoleSettings        from './pages/RoleSettings'

import './index.css'

function AppLayout({ children }) {
  return (
    <div className="flex min-h-screen bg-gray-50">
      <DesktopSidebar />
      <div className="flex-1 flex flex-col min-w-0">
        <MobileHeader />
        <main className="flex-1 px-4 py-6 lg:px-8 lg:py-8 w-full">
          {children}
        </main>
      </div>
    </div>
  )
}

function P({ children, perm }) {
  return (
    <ProtectedRoute requirePerm={perm}>
      <OnboardingProvider>
        <AppLayout>{children}</AppLayout>
        <WelcomeModal />
        <TourSpotlight />
        <TourGuide />
      </OnboardingProvider>
    </ProtectedRoute>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>

        {/* ── Public ──────────────────────────────────────────────────── */}
        <Route path="/login"          element={<Login />} />
        <Route path="/signup"         element={<Signup />} />
        <Route path="/setup"          element={<OrgSetup />} />
        <Route path="/select-org"     element={<OrgSelector />} />
        <Route path="/invite/:token"  element={<InviteAccept />} />
        <Route path="/choose-plan"    element={<ProtectedRoute><ChoosePlan /></ProtectedRoute>} />

        {/* ── Protected ───────────────────────────────────────────────── */}
        <Route path="/dashboard"       element={<P perm="menu.dashboard"><Dashboard /></P>} />
        <Route path="/farms"           element={<P perm="menu.farms"><Farms /></P>} />
        <Route path="/farms/:id"       element={<P perm="menu.farms"><FarmDetail /></P>} />
        <Route path="/farms/:farmId/batches/:batchId" element={<P perm="menu.batches"><BatchDetail /></P>} />
        <Route path="/batches"         element={<P perm="menu.batches"><Batches /></P>} />
        <Route path="/batches/:id/report" element={<P perm="menu.batches"><BatchReport /></P>} />
        <Route path="/procurement"     element={<P perm="menu.procurement"><Procurement /></P>} />
        <Route path="/stock"           element={<P perm="menu.stock"><Stock /></P>} />
        <Route path="/vendors"         element={<P perm="menu.vendors"><Vendors /></P>} />
        <Route path="/vendors/:id"     element={<P perm="menu.vendors"><VendorDetail /></P>} />
        <Route path="/sales"           element={<P perm="menu.sales"><Sales /></P>} />
        <Route path="/cash-collection" element={<P perm="menu.cash_collection"><CashCollection /></P>} />
        <Route path="/expenses"        element={<P perm="menu.expenses"><Expenses /></P>} />
        <Route path="/suppliers"       element={<P perm="menu.suppliers"><Suppliers /></P>} />
        <Route path="/suppliers/:id"   element={<P perm="menu.suppliers"><SupplierDetail /></P>} />
        <Route path="/accounts"        element={<P perm="menu.accounts"><AccountsPage /></P>} />
        <Route path="/reports/pl"           element={<P perm="menu.reports_pl"><PLReport /></P>} />
        <Route path="/reports/fcr"          element={<P perm="menu.reports_fcr"><FCRReport /></P>} />
        <Route path="/reports/trial-balance" element={<P perm="menu.trial_balance"><TrialBalance /></P>} />
        <Route path="/growing-fees"    element={<P perm="menu.growing_fees"><GrowingFees /></P>} />
        <Route path="/assets"          element={<P perm="menu.assets"><FixedAssets /></P>} />
        <Route path="/visits"          element={<P perm="menu.visits"><Visits /></P>} />

        {/* Settings */}
        <Route path="/settings/catalog"      element={<P perm="menu.catalog_settings"><CatalogSettings /></P>} />
        <Route path="/settings/growing-fee"  element={<P perm="menu.growing_fee_config"><GrowingFeeSettings /></P>} />
        <Route path="/settings/roles"        element={<P perm="menu.roles"><RoleSettings /></P>} />
        <Route path="/settings/profile"      element={<P><Profile /></P>} />
        <Route path="/settings/organization" element={<Navigate to="/settings/profile?tab=org" replace />} />
        <Route path="/settings/team"         element={<Navigate to="/settings/profile?tab=team" replace />} />

        {/* Default redirect */}
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
