import { FastifyReply, FastifyRequest } from 'fastify';
import { notificationsService } from './notifications.service.js';
import { successResponse, errorResponse } from '../../utils/apiResponse.js';
import webpush from 'web-push';
import { pushSubscriptionSchema, pushEndpointSchema, PushError } from './notifications.schemas.js';

export class NotificationsController {
  public async status(request: FastifyRequest<{ Body: { endpoint?: string; timeZone?: string } }>, reply: FastifyReply) {
    const endpoint = pushEndpointSchema.safeParse(request.body?.endpoint);
    if (!endpoint.success) return reply.status(400).send(errorResponse('Invalid push subscription.'));
    reply.header('cache-control', 'no-store');
    await notificationsService.saveTimeZone(request.user.userId, endpoint.data, request.body.timeZone);
    return reply.send(successResponse({ subscribed: await notificationsService.isSubscribed(request.user.userId, endpoint.data) }));
  }
  /**
   * Get public VAPID key for browser PushManager subscription
   */
  public async getPublicKey(_request: FastifyRequest, reply: FastifyReply) {
    const publicKey = notificationsService.getPublicKey();
    return reply.send(successResponse({ publicKey }));
  }

  /**
   * Save client push subscription in database
   */
  public async subscribe(
    request: FastifyRequest<{ Body: { subscription: webpush.PushSubscription; timeZone?: string } }>,
    reply: FastifyReply
  ) {
    const userId = request.user.userId;
    const { subscription } = request.body || {};

    const parsed = pushSubscriptionSchema.safeParse(subscription);
    if (!parsed.success) {
      return reply.status(400).send(errorResponse('Invalid push subscription payload'));
    }

    try {
      await notificationsService.saveSubscription(userId, parsed.data);
      await notificationsService.saveTimeZone(userId, parsed.data.endpoint, request.body.timeZone);
    }
    catch (error) { if (error instanceof PushError) return reply.status(error.statusCode).send(errorResponse(error.message)); throw error; }
    return reply.send(successResponse(null, 'Web Push subscription saved successfully'));
  }

  /**
   * Remove push subscription on permission revocation or opt-out
   */
  public async unsubscribe(
    request: FastifyRequest<{ Body: { endpoint: string } }>,
    reply: FastifyReply
  ) {
    const { endpoint } = request.body || {};
    const parsed = pushEndpointSchema.safeParse(endpoint);
    if (!parsed.success) return reply.status(400).send(errorResponse('Invalid push subscription.'));
    await notificationsService.removeSubscription(request.user.userId, parsed.data);
    return reply.send(successResponse(null, 'Unsubscribed successfully'));
  }

  /**
   * Send a test push notification to verify setup on desktop or mobile lockscreen
   */
  public async sendTestPush(request: FastifyRequest<{ Body: { endpoint?: string } }>, reply: FastifyReply) {
    const userId = request.user.userId;
    const endpoint = pushEndpointSchema.safeParse(request.body?.endpoint);
    if (!endpoint.success) return reply.status(400).send(errorResponse('Enable notifications on this device before testing.'));
    const result = await notificationsService.sendPushToUser(userId, {
      title: '⚡ ApplyTrack Notification Active!',
      body: 'You are now ready to receive OA deadlines and interview alerts directly on your device.',
      url: '/'
    }, endpoint.data);

    if (result.sent === 0) {
      if (result.errorDetails === 'NO_SUBSCRIPTIONS' || result.total === 0) {
        return reply.status(400).send(
          errorResponse('No active push subscriptions found. Please click "Enable" to activate notifications on this browser.')
        );
      }
      return reply.status(400).send(
        errorResponse('The push service could not deliver the test. Re-enable notifications on this device and try again.')
      );
    }

    return reply.send(successResponse(result, 'The push service accepted the test. Check this device for delivery.'));
  }
}

export const notificationsController = new NotificationsController();
export default notificationsController;
