'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useApp } from '@/lib/store'

export default function Home() {
  const { state } = useApp()
  const router = useRouter()

  useEffect(() => {
    if (state.token) {
      router.replace('/explorer/projects')
    } else {
      router.replace('/login')
    }
  }, [state.token, router])

  return null
}
