import Link from 'next/link';

export default function HomePage() {
  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-900 to-gray-800 text-white">
      <nav className="border-b border-gray-700 p-4">
        <div className="mx-auto max-w-6xl flex justify-between items-center">
          <h1 className="text-2xl font-bold">SAPSucks</h1>
          <div className="flex gap-4">
            <Link
              href="/login"
              className="px-4 py-2 rounded hover:bg-gray-700 transition"
            >
              Login
            </Link>
            <Link
              href="/register"
              className="px-4 py-2 bg-blue-600 rounded hover:bg-blue-700 transition"
            >
              Get Started
            </Link>
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-6xl px-4 py-20">
        <div className="text-center">
          <h2 className="text-5xl font-bold mb-6">
            The Open Source ERP That Doesn&apos;t Suck
          </h2>
          <p className="text-xl text-gray-300 mb-8 max-w-2xl mx-auto">
            A free, modern, and actually usable alternative to SAP. Built for
            small and mid-sized businesses who need ERP without the enterprise
            price tag.
          </p>
          <div className="flex gap-4 justify-center">
            <Link
              href="/register"
              className="px-8 py-3 bg-blue-600 rounded-lg text-lg font-semibold hover:bg-blue-700 transition"
            >
              Start Free
            </Link>
            <a
              href="https://github.com/your-org/sapsucks"
              className="px-8 py-3 border border-gray-600 rounded-lg text-lg font-semibold hover:bg-gray-800 transition"
            >
              View on GitHub
            </a>
          </div>
        </div>

        <div className="grid md:grid-cols-3 gap-8 mt-20">
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">Sales & Distribution</h3>
            <p className="text-gray-400">
              Manage customers, quotes, orders, and invoices with an intuitive
              interface.
            </p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">
              Inventory & Warehousing
            </h3>
            <p className="text-gray-400">
              Track products, manage stock levels, and handle warehouse
              operations efficiently.
            </p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">Purchasing</h3>
            <p className="text-gray-400">
              Streamline vendor management, purchase orders, and procurement
              workflows.
            </p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">Finance & Accounting</h3>
            <p className="text-gray-400">
              Full general ledger, accounts receivable/payable, and financial
              reporting.
            </p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">Multi-Tenant</h3>
            <p className="text-gray-400">
              Secure organization isolation with role-based access control built
              in.
            </p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-3">API-First</h3>
            <p className="text-gray-400">
              Type-safe tRPC API for building custom integrations and
              extensions.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-gray-700 p-8 mt-20">
        <div className="mx-auto max-w-6xl text-center text-gray-400">
          <p>
            Open source under AGPL license. Built with Next.js, TypeScript, and
            PostgreSQL.
          </p>
        </div>
      </footer>
    </div>
  );
}
