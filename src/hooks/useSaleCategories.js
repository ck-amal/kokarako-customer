import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabaseClient'

// Active chicken-sale categories (Al Faham, First Quality, Second Quality, ...)
// for the current org — shared by every place a chicken sale is recorded.
export function useActiveSaleCategories(organizationId) {
  const [categories, setCategories] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!organizationId) return
    let cancelled = false
    setLoading(true)
    supabase
      .from('sale_categories')
      .select('id, name')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => {
        if (cancelled) return
        setCategories(data || [])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [organizationId])

  return { categories, loading }
}
