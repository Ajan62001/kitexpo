'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { apiRegister } from '@/lib/api'

export default function RegisterPage() {
  const router = useRouter()
  const [form, setForm] = useState({
    first_name: '',
    last_name: '',
    knox_id: '',
    password: '',
    password_confirmation: '',
  })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  function update(field: string, val: string) {
    setForm(prev => ({ ...prev, [field]: val }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (form.password !== form.password_confirmation) {
      setError('Passwords do not match')
      return
    }
    setLoading(true)
    try {
      await apiRegister(form)
      router.push('/login')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed')
    } finally {
      setLoading(false)
    }
  }

  const fields = [
    { label: 'First name',            field: 'first_name',           placeholder: 'Jane',                    type: 'text',     autoComplete: 'given-name' },
    { label: 'Last name',             field: 'last_name',            placeholder: 'Smith',                   type: 'text',     autoComplete: 'family-name' },
    { label: 'Knox ID',               field: 'knox_id',              placeholder: 'your_knox_id',            type: 'text',     autoComplete: 'username' },
    { label: 'Password',              field: 'password',             placeholder: 'Create a strong password', type: 'password', autoComplete: 'new-password' },
    { label: 'Confirm password',      field: 'password_confirmation', placeholder: 'Repeat your password',   type: 'password', autoComplete: 'new-password' },
  ]

  return (
    <div className="min-h-screen flex">
      {/* ── Left branded panel ─────────────────────────────────────────── */}
      <div
        className="hidden lg:flex lg:w-1/2 flex-col justify-between p-12 relative overflow-hidden"
        style={{ backgroundColor: '#0F172A' }}
      >
        <div
          className="absolute inset-0 opacity-10"
          style={{
            backgroundImage:
              'radial-gradient(circle at 80% 30%, #2563EB 0%, transparent 60%), radial-gradient(circle at 20% 80%, #3B82F6 0%, transparent 50%)',
          }}
        />

        <div className="relative z-10">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-blue-600 flex items-center justify-center">
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
              </svg>
            </div>
            <span className="text-white text-lg font-bold tracking-tight">Quest</span>
          </div>
        </div>

        <div className="relative z-10">
          <h1 className="text-5xl font-extrabold text-white leading-tight mb-4">
            Get started<br />in seconds.
          </h1>
          <p className="text-blue-300 text-lg leading-relaxed max-w-sm">
            Create your account to start exploring and configuring kits from your release directories.
          </p>
        </div>

        <div className="relative z-10 flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-blue-800 flex items-center justify-center text-blue-300 text-xs font-bold">
            KE
          </div>
          <p className="text-blue-400 text-sm">Kit Explorer &mdash; SSIR Tools</p>
        </div>
      </div>

      {/* ── Right form panel ───────────────────────────────────────────── */}
      <div className="flex-1 flex items-center justify-center bg-slate-50 px-6 py-12">
        <div className="w-full max-w-md">
          {/* Mobile logo */}
          <div className="lg:hidden flex items-center gap-2 mb-10">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center">
              <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
              </svg>
            </div>
            <span className="text-gray-900 font-bold text-lg">Quest</span>
          </div>

          <div className="bg-white rounded-2xl shadow-xl border border-gray-100 p-8">
            <div className="mb-8">
              <h2 className="text-2xl font-bold text-gray-900 mb-1">Create an account</h2>
              <p className="text-gray-500 text-sm">Fill in your details to get started</p>
            </div>

            {error && (
              <div className="mb-6 flex items-start gap-3 bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">
                <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {/* First + Last name side by side */}
              <div className="grid grid-cols-2 gap-3">
                {fields.slice(0, 2).map(({ label, field, placeholder, type, autoComplete }) => (
                  <div key={field}>
                    <label className="block text-sm font-medium text-gray-700 mb-1.5">{label}</label>
                    <input
                      type={type}
                      placeholder={placeholder}
                      value={(form as Record<string, string>)[field]}
                      onChange={e => update(field, e.target.value)}
                      className="input-field"
                      autoComplete={autoComplete}
                      required
                    />
                  </div>
                ))}
              </div>

              {/* Remaining fields */}
              {fields.slice(2).map(({ label, field, placeholder, type, autoComplete }) => (
                <div key={field}>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">{label}</label>
                  <input
                    type={type}
                    placeholder={placeholder}
                    value={(form as Record<string, string>)[field]}
                    onChange={e => update(field, e.target.value)}
                    className="input-field"
                    autoComplete={autoComplete}
                    required
                  />
                </div>
              ))}

              <button
                type="submit"
                disabled={loading}
                className="btn-primary w-full py-3 text-base mt-2"
              >
                {loading ? (
                  <>
                    <span className="spinner" />
                    Creating account&hellip;
                  </>
                ) : (
                  'Create account'
                )}
              </button>
            </form>

            <p className="text-center text-sm text-gray-500 mt-6">
              Already have an account?{' '}
              <Link href="/login" className="text-blue-600 font-medium hover:text-blue-700 hover:underline transition-colors">
                Sign in
              </Link>
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
