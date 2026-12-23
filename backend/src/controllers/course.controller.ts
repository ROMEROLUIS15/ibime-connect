import { Request, Response, NextFunction } from 'express';
import { CourseService } from '../services/course.service.js';

export class CourseController {
  handleList = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const courses = await CourseService.listActive(req.requestId);

      // La agenda cambia desde el panel de Supabase: no debe quedar en caché.
      res.set('Cache-Control', 'no-store');
      return res.status(200).json({ courses });
    } catch (error) {
      next(error);
    }
  };
}
