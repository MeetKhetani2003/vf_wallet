import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthenticatedRequest } from '../middleware/auth';

/**
 * GET /api/admin/expenses
 * Lists all active (non-archived) expenses along with the total expense sum.
 * Accessible to all authenticated Staff and Super Admin.
 */
export const getExpenses = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const { category, search } = req.query;

    const whereClause: any = {
      isArchived: { not: true },
    };

    if (category && typeof category === 'string' && category.trim() && category !== 'all') {
      whereClause.category = category.trim();
    }

    if (search && typeof search === 'string' && search.trim()) {
      const q = search.trim();
      whereClause.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { category: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
        { createdByName: { contains: q, mode: 'insensitive' } },
      ];
    }

    const expenses = await prisma.expense.findMany({
      where: whereClause,
      orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }],
    });

    const totalExpensePaise = expenses.reduce((sum, item) => sum + (item.amountPaise || 0), 0);

    return res.status(200).json({
      success: true,
      expenses,
      totalExpensePaise,
      totalExpenseRupees: totalExpensePaise / 100,
      count: expenses.length,
    });
  } catch (error: any) {
    console.error('Error in getExpenses:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve expenses.',
    });
  }
};

/**
 * POST /api/admin/expenses
 * Creates a new operational expense entry.
 * Accessible to all authenticated Staff and Super Admin.
 */
export const createExpense = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const { title, category, amountPaise, amount, notes, expenseDate } = req.body;

    if (!title || typeof title !== 'string' || !title.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Expense title / description is required.',
      });
    }

    let parsedAmountPaise = Number(amountPaise);
    if (isNaN(parsedAmountPaise) || parsedAmountPaise <= 0) {
      if (amount !== undefined && !isNaN(Number(amount))) {
        parsedAmountPaise = Math.round(Number(amount) * 100);
      }
    }

    if (isNaN(parsedAmountPaise) || parsedAmountPaise <= 0) {
      return res.status(400).json({
        success: false,
        error: 'Expense amount must be greater than zero.',
      });
    }

    let parsedDate = new Date();
    if (expenseDate) {
      const candidate = new Date(expenseDate);
      if (!isNaN(candidate.getTime())) {
        parsedDate = candidate;
      }
    }

    const cleanCategory =
      category && typeof category === 'string' && category.trim()
        ? category.trim()
        : 'General';

    const expense = await prisma.expense.create({
      data: {
        title: title.trim(),
        category: cleanCategory,
        amountPaise: parsedAmountPaise,
        notes: notes && typeof notes === 'string' && notes.trim() ? notes.trim() : null,
        expenseDate: parsedDate,
        createdById: req.user.userId,
        createdByName: req.user.name,
        isArchived: false,
      },
    });

    return res.status(201).json({
      success: true,
      message: `Expense "${expense.title}" (₹${(expense.amountPaise / 100).toLocaleString('en-IN')}) added successfully.`,
      expense,
    });
  } catch (error: any) {
    console.error('Error in createExpense:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to create expense entry.',
    });
  }
};

/**
 * DELETE /api/admin/expenses/:id
 * Soft-deletes (archives) an expense entry so it is removed from app totals and lists.
 * Accessible to all authenticated Staff and Super Admin.
 */
export const deleteExpense = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required.' });
    }

    const { id } = req.params;
    const existing = await prisma.expense.findUnique({ where: { id } });

    if (!existing || existing.isArchived) {
      return res.status(404).json({
        success: false,
        error: 'Expense record not found.',
      });
    }

    await prisma.expense.update({
      where: { id },
      data: {
        isArchived: true,
        archivedAt: new Date(),
        archivedById: req.user.userId,
      },
    });

    return res.status(200).json({
      success: true,
      message: `Expense "${existing.title}" removed.`,
    });
  } catch (error: any) {
    console.error('Error in deleteExpense:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to delete expense.',
    });
  }
};
