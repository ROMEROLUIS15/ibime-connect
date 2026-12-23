import { useQuery } from '@tanstack/react-query';
import { listCourses } from '@/services';

export function useCourses() {
  return useQuery({
    queryKey: ['courses'],
    // apiFetch no lanza: React Query necesita el error para su estado de fallo.
    queryFn: async () => {
      const result = await listCourses();
      if (result.ok === false) throw new Error(result.error);
      return result.data.courses;
    },
    // Evita repetir la petición en cada cambio de pestaña (el API tiene límite por IP).
    staleTime: 60_000,
  });
}
